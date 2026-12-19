import importlib.util
import json
import os
import re
import sys
import uuid

from flask import Flask, Response, request, jsonify
from flask_cors import CORS

# interaction/ and rag/ are sibling directories, not installed packages —
# resolve their paths from this file's own location (not the process's
# CWD) so this works regardless of where the server is launched from.
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
INTERACTION_DIR = os.path.join(BASE_DIR, "..", "interaction")
RAG_DIR = os.path.join(BASE_DIR, "..", "rag")
RAG_APP_FILE = os.path.join(BASE_DIR, "..", "rag", "app.py")
sys.path.append(INTERACTION_DIR)
sys.path.append(RAG_DIR)

from context import ConversationContext  # noqa: E402
import main as interaction_main  # noqa: E402
import tts as interaction_tts  # noqa: E402
from faculty_directory import build_faculty_directory  # noqa: E402
from placement_directory import build_placement_directory  # noqa: E402
from department_directory import build_department_directory  # noqa: E402
from place_lookup import find_places  # noqa: E402
from closures import closures_bp  # noqa: E402  (closed corridors, emergency switch)


app = Flask(__name__)
# Keep local development convenient while requiring production deployments
# to name their frontend origin(s) explicitly. Set
# NAVIKA_CORS_ORIGINS to a comma-separated list, for example:
# https://main.xxxxx.amplifyapp.com,https://navika.example.edu
_cors_origins = [
    origin.strip()
    for origin in os.environ.get(
        "NAVIKA_CORS_ORIGINS",
        "http://localhost:5173,http://127.0.0.1:5173,"
        "http://localhost:5174,http://127.0.0.1:5174,"
        "http://localhost:5175,http://127.0.0.1:5175,"
        "http://localhost:5176,http://127.0.0.1:5176",
    ).split(",")
    if origin.strip()
]
CORS(app, resources={r"/api/*": {"origins": _cors_origins}})
app.register_blueprint(closures_bp)

MAX_HISTORY = 5

# One ConversationContext (NLU follow-ups) plus the recent question/answer
# pairs (RAG follow-ups) per browser session, kept in memory. Fine for
# a single-process demo deployment; a multi-worker/production setup
# would need a shared store (Redis, a DB) instead, since each worker
# process would otherwise have its own separate SESSIONS dict.
SESSIONS = {}

_rag = None


def get_session(session_id):
    if session_id not in SESSIONS:
        SESSIONS[session_id] = {"context": ConversationContext(), "exchanges": []}
    return SESSIONS[session_id]


def get_rag():
    """Load rag/app.py once, by path. Importing it as `app` would pick up
    this file instead, since both modules share that name."""
    global _rag
    if _rag is None:
        # rag/app.py imports its sibling modules (spatial_lookup, ...).
        sys.path.append(os.path.dirname(RAG_APP_FILE))
        spec = importlib.util.spec_from_file_location("navika_rag_app", RAG_APP_FILE)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        _rag = module
    return _rag


def direct_official_answer(question):
    """Serve a key role lookup from the checked-in official corpus, without an LLM call."""
    normalized_question = (question or "").lower()
    if not (
        "who" in normalized_question
        and "vice principal" in re.sub(r"[-\s]+", " ", normalized_question)
        and not re.search(r"\b(?:where|location|floor|office|route|directions?)\b", normalized_question)
    ):
        return ""

    corpus_path = os.path.join(RAG_DIR, "data", "official_site_corpus.jsonl")
    try:
        with open(corpus_path, "r", encoding="utf-8") as corpus_file:
            for line in corpus_file:
                record = json.loads(line)
                metadata = record.get("metadata") or {}
                if metadata.get("source", "").rstrip("/") != "https://mgmits.ac.in/vice-principal":
                    continue
                profile = record.get("text", "").lower()
                if "dr chikku abraham" in profile and "professional expertise lies in" in profile:
                    return (
                        "The MITS Vice Principal page identifies Dr. Chikku Abraham as Vice Principal and a Professor in the "
                        "Electrical and Electronics Engineering Department. The profile lists expertise in Power Electronic "
                        "Converters, Renewable Energy Integration, and Energy Conservation & Management."
                    )
    except (OSError, json.JSONDecodeError):
        app.logger.exception("Could not read the official Vice Principal profile from the campus corpus.")
    return ""


def answer_from_rag(structured_query, exchanges, places):
    question = structured_query.get("raw_text") or structured_query.get("clean_text") or ""
    intent = structured_query.get("intent")
    is_malayalam = any("\u0d00" <= character <= "\u0d7f" for character in question)
    conversational_answers = {
        "greeting": (
            "ഹലോ! സ്വാഗതം. ഇന്ന് എങ്ങനെ സഹായിക്കാം? MITS-നെക്കുറിച്ച് ചോദ്യങ്ങൾ ചോദിക്കൂ."
            if is_malayalam else
            "Hello! Welcome. How can I help you today? Feel free to ask me any questions about MITS."
        ),
        "goodbye": (
            "വീണ്ടും കാണാം! MITS-നെക്കുറിച്ച് സഹായം ആവശ്യമുണ്ടെങ്കിൽ ചോദിക്കൂ."
            if is_malayalam else
            "Goodbye! Feel free to ask whenever you need help with MITS."
        ),
        "help": (
            "MITS ക്യാമ്പസ് സ്ഥലങ്ങൾ, ആളുകൾ, വകുപ്പുകൾ, പ്രവേശനം, പ്ലേസ്‌മെന്റ്, കോളേജ് വിവരങ്ങൾ എന്നിവയിൽ സഹായിക്കാം."
            if is_malayalam else
            "I can help with MITS campus locations, people, departments, admissions, placements, and college information."
        ),
    }
    if intent in conversational_answers:
        return conversational_answers[intent]

    direct_answer = direct_official_answer(question)
    if direct_answer:
        return direct_answer

    try:
        return get_rag().ask_question(
            structured_query["clean_text"],
            history=exchanges,
            intent=structured_query["intent"],
            places=places,
        )
    except Exception as error:
        app.logger.exception("RAG unavailable: %s", error)
        return "Sorry, I can't reach the campus knowledge base right now. Please try again in a moment."


def answer_for_found_places(answer, message, places):
    """Replace a contradictory RAG fallback when navigation found a place."""
    if not places:
        return answer

    # A matched map destination is useful only when the user asked for a
    # location/route. Don't turn identity or information questions (e.g.
    # "who is the principal?") into route instructions.
    asks_for_route = bool(re.search(
        r"\b(?:lead|guide|take|bring|navigate)\s+me\s+to\b|"
        r"\b(?:directions?|route|way)\s+to\b|"
        r"\bwhere\s+(?:is|are)\s+(?:the\s+)?(?:principal(?:'s)?\s+office|vice\s+principal(?:'s)?\s+office)\b|"
        r"\b(?:location|floor|block)\s+of\b",
        message, re.IGNORECASE,
    ))
    if not asks_for_route:
        return answer

    normalized = (answer or "").lower().replace("’", "'")
    not_found_markers = (
        "couldn't find that information",
        "don't have enough information to answer that confidently",
        "കണ്ടെത്താൻ കഴിഞ്ഞില്ല",
    )
    if not any(marker in normalized for marker in not_found_markers):
        return answer

    if any("\u0d00" <= character <= "\u0d7f" for character in message):
        return "ക്യാമ്പസ് മാപ്പിൽ ഈ സ്ഥലം കണ്ടെത്തി. വഴി കാണാൻ താഴെയുള്ള “വഴി കാണിക്കുക” ബട്ടൺ തിരഞ്ഞെടുക്കൂ."

    names = [place.get("name") for place in places if place.get("name")]
    destination = " and ".join(names) if names else "this location"
    return f'I found {destination} in the campus map. Use “Show me the way” below to view the route.'


@app.route("/api/health", methods=["GET"])
def health():
    """Liveness check: confirms only that the Flask process is responding."""
    return jsonify({"status": "ok"})


@app.route("/api/ready", methods=["GET"])
def ready():
    """Readiness check: load and verify the RAG runtime dependencies.

    This is intentionally separate from /api/health so an orchestrator can
    distinguish a live Flask process from one that can answer campus
    questions. It may perform the one-time model/index load on first call.
    """
    try:
        status = get_rag().readiness_status()
        ready_state = status["ready"]
        return jsonify({"status": "ready" if ready_state else "not_ready", **status}), (200 if ready_state else 503)
    except Exception as error:
        app.logger.exception("RAG readiness check failed: %s", error)
        return jsonify({
            "status": "not_ready",
            "checks": {"rag_runtime": False},
            "reason": "The knowledge base runtime could not be loaded.",
        }), 503


@app.route("/api/chat", methods=["POST"])
def chat():
    data = request.get_json(silent=True) or {}
    message = (data.get("message") or "").strip()
    session_id = data.get("session_id") or str(uuid.uuid4())

    if not message:
        return jsonify({"error": "message is required"}), 400

    session = get_session(session_id)

    direct_answer = direct_official_answer(message)
    if direct_answer:
        session["exchanges"] = (
            session["exchanges"] + [{"question": message, "answer": direct_answer}]
        )[-MAX_HISTORY:]
        return jsonify({
            "session_id": session_id,
            "answer": direct_answer,
            "intent": "get_info",
            "confidence": 1.0,
            "places": [],
            "entities": ["Vice Principal"],
            "resolved_from_context": False,
        })

    structured_query = interaction_main.process_query(message, session["context"])

    places = find_places(structured_query["clean_text"])
    answer = answer_from_rag(structured_query, session["exchanges"], places)
    answer = answer_for_found_places(answer, message, places)
    session["exchanges"] = (session["exchanges"] + [{"question": message, "answer": answer}])[-MAX_HISTORY:]

    return jsonify({
        "session_id": session_id,
        "answer": answer,
        "intent": structured_query["intent"],
        "confidence": structured_query["confidence"],
        "places": places,
        "entities": structured_query["entities"],
        "resolved_from_context": structured_query["resolved_from_context"],
    })


@app.route("/api/tts/malayalam", methods=["POST"])
def tts_malayalam():
    """
    Synthesizes Malayalam speech server-side and returns it as a WAV
    file. Exists because the browser's own Web Speech API (used for
    English in the frontend) has no usable Malayalam voice on this
    system — same gap tts.py's pyttsx3 path has — so Malayalam voice
    output has to be rendered here, with tts.py's VITS pipeline, rather
    than left to window.speechSynthesis.
    """

    data = request.get_json(silent=True) or {}
    text = (data.get("text") or "").strip()

    if not text:
        return jsonify({"error": "text is required"}), 400

    try:
        wav_bytes = interaction_tts.synthesize_malayalam_wav(text)
    except Exception as error:
        return jsonify({"error": f"Malayalam TTS unavailable: {error}"}), 500

    return Response(wav_bytes, mimetype="audio/wav")


# Built once at process startup, not per-request: it's a pure parse of
# the already-crawled staff/faculty pages (no LLM call, no network
# request), so there's nothing to gain from redoing it on every hit, and
# the result only changes when the site is re-crawled and this process
# is restarted anyway.
FACULTY_DIRECTORY = build_faculty_directory()
PLACEMENT_DIRECTORY = build_placement_directory()
# Passed the already-built faculty list rather than building its own --
# department_directory.py cross-references it for each department's HOD
# photo, and faculty_directory.build_faculty_directory() does a ~10s live
# fetch per staff/faculty page; redoing that here would double startup
# time for no benefit.
DEPARTMENT_DIRECTORY = build_department_directory(FACULTY_DIRECTORY)


@app.route("/api/faculty", methods=["GET"])
def faculty_directory():
    return jsonify({"faculty": FACULTY_DIRECTORY})


@app.route("/api/placements", methods=["GET"])
def placement_directory():
    return jsonify({"batches": PLACEMENT_DIRECTORY})


@app.route("/api/departments", methods=["GET"])
def department_directory():
    return jsonify({"departments": DEPARTMENT_DIRECTORY})


@app.route("/api/reset", methods=["POST"])
def reset():
    data = request.get_json(silent=True) or {}
    session_id = data.get("session_id")

    if session_id in SESSIONS:
        SESSIONS[session_id]["context"].reset()
        SESSIONS[session_id]["exchanges"] = []

    return jsonify({"status": "ok"})


if __name__ == "__main__":
    port = int(os.environ.get("PORT", 8000))
    app.run(host="0.0.0.0", port=port, debug=False, use_reloader=False)
