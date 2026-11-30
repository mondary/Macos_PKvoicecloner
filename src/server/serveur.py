"""PK Voice Cloner — interface locale de clonage de voix (VoxCPM2, MPS).

Endpoints :
  GET  /                page HTML
  POST /api/voix        upload audio (m4a/mp3/wav/webm) -> conversion + transcription
  GET  /api/voix        bibliothèque de voix clonées (data/voix)
  POST /api/voix/{id}/choisir  active une voix de la bibliothèque
  GET  /api/voix/{id}/wav      écoute du clip de référence
  DELETE /api/voix/{id} supprime une voix de la bibliothèque
  POST /api/livres      upload EPUB -> projet de livre découpé en chapitres
  GET  /api/livres      bibliothèque de livres (data/livres)
  GET  /api/livres/{id}          détail d'un livre (projet.json)
  GET|PUT /api/livres/{id}/chapitre/{n}  lecture / édition du texte d'un chapitre
  POST /api/livres/{id}/chapitre/{n}/scinder  coupe un chapitre au curseur
  POST /api/livres/{id}/analyser analyse IA : cast + tagage des voix (202, suivi via projet)
  POST /api/livres/{id}/renommer renomme le livre / rectifie l'auteur
  DELETE /api/livres/{id}        supprime le projet de livre
  GET  /api/livres/{id}/couverture       image de couverture
  GET|POST /api/ia/config        configuration LLM OpenAI-compatible (clé masquée en lecture)
  POST /api/ia/tester            vérifie l'endpoint et la clé
  POST /api/laya/charger         charge le modèle local Laya (contrôle d'attribution)
  GET  /api/laya/etat            état du modèle Laya
  POST /api/livres/{id}/chapitre/{n}/verifier  relecture locale des attributions
  POST /api/livres/{id}/chapitre/{n}/exporter  concatène les segments en un WAV
  POST /api/livres/{id}/exporter    assemble le livre en M4B chapitré (202, suivi via /export)
  GET  /api/livres/{id}/export      état de l'export M4B
  GET  /api/livres/{id}/fichier     téléchargement du M4B
  POST /api/generer     {texte, vitesse, transcript} -> job id
                        (moteur piper : {texte, vitesse, piper_voix, piper_locuteur} ;
                         tonalite en demi-tons, -12…+12)
  POST /api/moteur      {moteur: voxcpm2|dots|qwen3|pocket|piper} changement de moteur TTS
  GET  /api/modeles     modèles téléchargeables + état installé
  POST /api/modeles/{id}/installer  télécharge les poids (et le paquet pip manquant)
  POST /api/modeles/{id}/activer    active un modèle et le charge pour de vrai
                                    (moteur TTS en mémoire, transcription préchauffée
                                    dans son environnement)
  POST /api/modeles/{id}/desactiver éteint un modèle actif (moteur TTS déchargé)
  DELETE /api/modeles/{id}          supprime les poids du cache Hugging Face
  GET  /api/piper/catalogue         catalogue des voix Piper (téléchargeables à la carte)
  GET  /api/piper/voix              voix Piper téléchargées sur ce Mac
  POST /api/piper/voix/{id}/installer   télécharge une voix Piper (202, suivi catalogue)
  DELETE /api/piper/voix/{id}           supprime une voix Piper du cache
  GET  /api/piper/apercu/{id}           extrait d'écoute d'une voix Piper (?locuteur=N)
  POST /api/livres/{id}/chapitre/{n}/reedecouper  phrase par phrase, sans nouvelle analyse IA
  POST /api/arreter     arrêt gracieux du serveur et libération du modèle
  GET  /api/job/{id}    état du job
  GET  /api/audio/{f}   fichier wav généré
  GET  /api/etat        modèle chargé ? voix définie ?

Tous les chemins dérivent de l'emplacement de ce fichier : le projet
peut vivre n'importe où sur le disque.
"""
import gc
import hashlib
import importlib.util
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import uuid
from urllib.parse import urlparse
from pathlib import Path

import soundfile as sf
import uvicorn
from fastapi import Body, FastAPI, File, HTTPException, UploadFile
from fastapi.responses import FileResponse, HTMLResponse
from fastapi.staticfiles import StaticFiles

if str(Path(__file__).resolve().parent) not in sys.path:      # livres.py / ia.py importables
    sys.path.insert(0, str(Path(__file__).resolve().parent))  # quel que soit le mode de lancement
import ia
import livres
import laya_local
import normalisation

SRC = Path(__file__).resolve().parent
PROJET = SRC.parent.parent
WEB = PROJET / "src" / "web"
SORTIES = PROJET / "data" / "sorties"
VOIX = PROJET / "data" / "voix"
LIVRES = PROJET / "data" / "livres"
FICHIER_IA = PROJET / "data" / "ia.json"
PID_FILE = PROJET / "data" / "run" / "serveur.pid"
# Le token HF est persisté (0600) : sans ça, chaque redémarrage du studio
# l'effaçait et les modèles protégés redemandaient un token déjà fourni.
TOKEN_FILE = PROJET / "data" / "hf_token"
if TOKEN_FILE.is_file() and not os.environ.get("HF_TOKEN"):
    try:
        _jeton = TOKEN_FILE.read_text(encoding="utf-8").strip()
        if _jeton.startswith("hf_"):
            os.environ["HF_TOKEN"] = _jeton
    except OSError:
        pass
APERCUS = PROJET / "data" / "apercus"        # extraits d'écoute des voix (Piper)
for _d in (SORTIES, VOIX, LIVRES, APERCUS, PID_FILE.parent):
    _d.mkdir(parents=True, exist_ok=True)

VITESSE_MIN, VITESSE_MAX = 0.75, 1.5
TONALITE_MIN, TONALITE_MAX = -12.0, 12.0      # demi-tons (asetrate/atempo, sans rubberband)

VERSION = next(
    (l.split("[", 1)[1].split("]", 1)[0].strip() for l in
     (PROJET / "CHANGELOG.md").read_text(encoding="utf-8").splitlines()
     if l.startswith("## [") and "Unreleased" not in l),
    "inconnue",
)

app = FastAPI(title="PK Voice Cloner")
app.mount("/assets", StaticFiles(directory=WEB / "assets"), name="assets")
modele = None                    # moteur TTS chargé en arrière-plan
moteur_actif = "voxcpm2"         # "voxcpm2" | "dots" (demandé)
moteur_lourd = "voxcpm2"         # dernier moteur de clonage demandé (hors Piper)
moteur_eteint = False            # désactivation explicite : aucune bascule implicite
moteur_pret = None               # moteur réellement présent dans `modele`
erreur_modele = None             # échec visible dans les clients
PIPER_VOIX: dict[str, object] = {}   # voix Piper résidentes : elles vivent À CÔTÉ
                                     # du moteur de clonage, jamais déchargées
                                     # par une génération (cache borné à 6 voix)
MOTEUR_LABELS = {"voxcpm2": "VoxCPM2", "dots": "dots.tts"}
# ------------------------------------------------------------------- Piper TTS
# Catalogue officiel des voix « prêtes à l'emploi » (sans clonage) : chaque
# voix est un couple ONNX + JSON (~20–80 Mo) du dépôt rhasspy/piper-voices,
# téléchargé individuellement dans le cache Hugging Face partagé.
PIPER_REPO = "rhasspy/piper-voices"
PIPER_ID_VALIDE = re.compile(r"^[a-z]{2}_[A-Z]{2}-[A-Za-z0-9_]+-(?:x_low|low|medium|high)$")
_piper_catalogue_cache: dict | None = None
# ------------------------------------------------------------------ Phonon TTS
# Gradium Phonon : voix françaises « prêtes à l'emploi » (sans clonage), moteur
# léger ~120 Mo co-résident. Chaque voix = latents 512-dim (~0,3 Mo, Apache-2.0)
# du dépôt gradium/phonon-voices. Le moteur gradium/phonon-40m-fr est GATED
# (CC BY-NC 4.0) : conditions à accepter + token HF — le flux existant
# « Token Hugging Face » du studio le gère (voir _installer_modele).
PHONON_MODELE = "gradium/phonon-40m-fr"
PHONON_VOIX_REPO = "gradium/phonon-voices"
PHONON_ID_VALIDE = re.compile(r"^[A-Za-z0-9_-]{8,24}$")
PHONON_VOIX: dict[str, object] = {}   # voix résidentes : elles vivent À CÔTÉ
# Modèles optionnels : paquets pip (nom pip, nom d'import) + dépôt de poids HF.
MODELES_TELECHARGEABLES = {
    "qwen3-tts": {
        "repo": "Qwen/Qwen3-TTS-12Hz-0.6B-Base",
        "moteur": "qwen3",
        "label": "Qwen3-TTS 0,6B",
        "taille": "~2–3 Go",
        "paquets": (("qwen-tts", "qwen_tts"),),
    },
    "pocket-tts": {
        "repo": "kyutai/pocket-tts",
        "moteur": "pocket",
        "label": "Pocket TTS",
        "taille": "~0,4 Go",
        "paquets": (("pocket-tts", "pocket_tts"),),
    },
    "piper": {
        "repo": PIPER_REPO,
        "moteur": "piper",
        "label": "Piper (voix prêtes à l'emploi)",
        "taille": "moteur léger · voix à la carte (~20–80 Mo)",
        "paquets": (("piper-tts", "piper"),),
        # le dépôt HF contient les 177 voix du catalogue : on ne télécharge
        # JAMAIS tout le snapshot, chaque voix s'installe individuellement
        # (voir /api/piper/voix/{id}/installer).
        "sans_poids": True,
    },
    "phonon-fr": {
        "repo": PHONON_MODELE,
        "moteur": "phonon",
        "label": "Phonon FR (15 voix)",
        "taille": "moteur léger ~120 Mo · voix à la carte (~0,3 Mo)",
        # runtime Rust ptts : ni PyTorch ni transformers, 15–20× le temps réel,
        # normalisation par langue et voix du catalogue résolues à la demande.
        "paquets": (("ptts", "ptts"),),
        # les voix vivent dans un autre dépôt (phonon-voices) : jamais de
        # snapshot complet, chaque voix s'installe individuellement.
        "voix_repo": PHONON_VOIX_REPO,
        # le dépôt contient aussi des GGUF (llama.cpp) : inutiles ici, on ne
        # tire que les poids dont ptts a besoin (~120 Mo).
        "instantane_motifs": ("*.safetensors", "*.json", "*.jinja", "tokenizer.model"),
    },
}
MODELES_ASR = {
    "whisper-large-v3": {"repo": "Systran/faster-whisper-large-v3", "moteur": "whisper", "label": "Whisper large-v3", "taille": "~3 Go", "categorie": "transcription", "paquets": (("faster-whisper", "faster_whisper"),)},
    "parakeet-redux": {"repo": "moondream/parakeet-redux", "moteur": "parakeet-redux", "label": "Parakeet Redux", "taille": "~178 Mo", "categorie": "transcription", "paquets": (("moondream>=2.4.1", "moondream"),), "environnement": ".venv-whisper"},
}
MODELES_CATEGORISATION = {
    "laya": {"repo": "convaiinnovations/laya", "moteur": "laya", "label": "Laya multilingue", "taille": "~800 Mo", "categorie": "categorisation", "paquets": (("laya", "laya"),)},
}
MOTEURS_CEUR = (  # catalogue des moteurs principaux
    {"id": "voxcpm2", "moteur": "voxcpm2", "repo": "openbmb/VoxCPM2", "label": "VoxCPM2", "taille": "~5 Go",
     "paquets": (("voxcpm", "voxcpm"),)},
    {"id": "dots", "moteur": "dots", "repo": "dots-studio/dots.tts-mf-2steps", "label": "dots.tts", "taille": "~4 Go"},
)
# Une ligne par moteur : à quoi il sert, pour que la liste des Modèles soit lisible.
RESUMES_MOTEURS = {
    "voxcpm2": "Clonage rapide · 30 langues",
    "dots": "Clonage haute fidélité 48 kHz",
    "qwen3": "Clonage compact 0,6B",
    "pocket": "Clonage très léger (Kyutai)",
    "piper": "177 voix prêtes · 30+ langues",
    "phonon": "15 voix françaises (Gradium)",
    "whisper": "Transcription de référence",
    "parakeet-redux": "Transcription rapide",
    "laya": "Analyse des dialogues",
}
# dépôts que l'app sait réellement charger (pour marquer la recherche HF)
REPOS_SUPPORTES = {m["repo"]: m["moteur"] for m in MOTEURS_CEUR}
REPOS_SUPPORTES.update({m["repo"]: m["moteur"] for m in MODELES_TELECHARGEABLES.values()})
ALIAS_FILE = PROJET / "data" / "alias_modeles.json"
verrou_gen = threading.Lock()    # une génération à la fois
transcripts = {}                 # hash audio -> transcript ASR
voix_courante = {}               # {"id", "wav", "transcript", "source"}
jobs = {}                        # id -> {etat, fichier?, erreur?, debut}
CACHES_VOIX: dict[str, tuple] = {}   # voix clonée -> cache de prompt réutilisé (mtime, époque, cache)
modele_epoch = 0                 # incrémenté à chaque moteur chargé (invalide les caches)
serveur_http: uvicorn.Server | None = None


def _shims_dots():
    """Import de dots_tts sur macOS : la normalisation pynini (WeTextProcessing)
    ne compile pas et le paquet exige des minors torch/torchaudio alignés alors
    que torchaudio plafonne plus bas — deux shims sans effet sur la génération."""
    import importlib.metadata as md
    import sys
    import types

    if "dots_tts" in sys.modules:
        return
    tn = types.ModuleType("tn")
    zh = types.ModuleType("tn.chinese")
    zhn = types.ModuleType("tn.chinese.normalizer")
    en = types.ModuleType("tn.english")
    enn = types.ModuleType("tn.english.normalizer")

    class _Normalisateur:  # stub : jamais appelé (normalize_text=False par défaut)
        def __init__(self, *args, **kwargs): pass
        def normalize(self, texte): return texte

    zhn.Normalizer = _Normalisateur
    enn.Normalizer = _Normalisateur
    tn.chinese, zh.normalizer = zh, zhn
    tn.english, en.normalizer = en, enn
    sys.modules.update({"tn": tn, "tn.chinese": zh, "tn.chinese.normalizer": zhn,
                        "tn.english": en, "tn.english.normalizer": enn})
    vraie_version = md.version
    md.version = lambda nom: "2.14.0" if nom == "torchaudio" else vraie_version(nom)
    import dots_tts  # noqa: F401
    md.version = vraie_version


def charger_voxcpm():
    from voxcpm import VoxCPM
    return VoxCPM.from_pretrained("openbmb/VoxCPM2", load_denoiser=False, device="mps")


def charger_dots():
    _shims_dots()
    import torch
    from dots_tts.runtime import DotsTtsRuntime

    runtime = DotsTtsRuntime.from_pretrained("dots-studio/dots.tts-mf-2steps", precision="float32")
    # le runtime ne connaît que cuda/cpu ; sur Apple Silicon MPS est ~2× plus rapide (bench local : 53 s vs 108 s)
    runtime.device = torch.device("mps")
    runtime.model = runtime.model.to(runtime.device)
    return runtime


def charger_qwen():
    import torch
    from qwen_tts import Qwen3TTSModel

    return Qwen3TTSModel.from_pretrained(
        "Qwen/Qwen3-TTS-12Hz-0.6B-Base",
        device_map="mps",
        dtype=torch.float32,
    )


def charger_pocket():
    import torch
    from pocket_tts import TTSModel

    model = TTSModel.load_model(language="french_24l")
    # chargé sur CPU par défaut ; MPS est ~2× plus rapide sur Apple Silicon
    return model.to(torch.device("mps"))


def charger_piper():
    """Moteur Piper : voix TTS prêtes à l'emploi, sans clonage.

    Chaque voix du catalogue est un petit modèle ONNX chargé à la demande
    (~0,4 s) ; le « chargement du moteur » vérifie donc juste le paquet pip
    et renvoie un cache de voix chargées."""
    import piper  # noqa: F401 — installable via Modèles → Piper → Installer

    return {"voix": {}}          # id voix -> PiperVoice chargée


def charger_phonon():
    """Moteur Phonon : voix françaises prêtes à l'emploi, sans clonage.

    Le modèle (~120 Mo) vit À CÔTÉ du moteur de clonage, comme les voix
    Piper : le « chargement du moteur » monte ses poids une fois pour toutes."""
    _moteur_phonon()             # lève une erreur claire si non installé
    return {"voix": {}}          # les voix (latents) vivent à côté, comme Piper


MOTEUR_LABELS["qwen3"] = "Qwen3-TTS 0,6B"
MOTEUR_LABELS["pocket"] = "Pocket TTS"
MOTEUR_LABELS["piper"] = "Piper"
MOTEUR_LABELS["phonon"] = "Phonon FR"
CHARGEURS = {"voxcpm2": charger_voxcpm, "dots": charger_dots, "qwen3": charger_qwen,
             "pocket": charger_pocket, "piper": charger_piper, "phonon": charger_phonon}
verrou_chargement = threading.Lock()


verrou_modele = threading.Lock()
chargements_en_cours: set[str] = set()   # moteurs en cours de chargement (un seul par moteur)


def chargement_en_cours(moteur: str | None = None) -> bool:
    """Un (ou ce) moteur est-il en train de charger ? Évite les doublons :
    deux chargements du même modèle sur MPS se disputent la mémoire et le GPU
    (assertion Metal au milieu d'une synthèse)."""
    with verrou_modele:
        return bool(chargements_en_cours) if moteur is None else moteur in chargements_en_cours


def charger_modele(moteur: str):
    global moteur_actif, moteur_pret, modele, erreur_modele, moteur_lourd, moteur_eteint, modele_epoch
    with verrou_modele:
        if moteur in chargements_en_cours:
            return                       # déjà en cours : les demandeurs attendent celui-ci
        chargements_en_cours.add(moteur)
    try:
        moteur_actif = moteur
        moteur_eteint = False
        if moteur != "piper":
            moteur_lourd = moteur
        erreur_modele = None
        print(f">> chargement du moteur {MOTEUR_LABELS[moteur]} (~1-2 min)...", flush=True)
        with verrou_chargement:   # un chargement à la fois, même en cas de double-clic
            try:
                instance = CHARGEURS[moteur]()
            except Exception as e:  # noqa: BLE001 — le studio reste utilisable via l'autre moteur
                if moteur == moteur_actif:
                    erreur_modele = str(e)[:500]
                print(f">> ÉCHEC chargement {moteur} : {e}", flush=True)
                return
        if moteur != moteur_actif:  # une bascule plus récente est passée entre-temps
            del instance
            gc.collect()
            return
        modele = instance
        moteur_pret = moteur
        modele_epoch += 1
        CACHES_VOIX.clear()          # les caches de voix appartiennent au moteur précédent
        print(">> moteur prêt.", flush=True)
    finally:
        with verrou_modele:
            chargements_en_cours.discard(moteur)


def _attendre_moteur(moteur: str, delai: float = 180.0) -> None:
    """Attend le moteur de clonage, et relance son chargement si personne ne s'en occupe."""
    debut = time.monotonic()
    while modele is None or moteur_pret != moteur:
        if erreur_modele:
            raise RuntimeError(erreur_modele)
        if time.monotonic() - debut > delai:
            raise RuntimeError("Le modèle ne répond pas après trois minutes. Réessaie ou change de moteur.")
        if not chargement_en_cours():
            threading.Thread(target=charger_modele, args=(moteur,), daemon=True).start()
        time.sleep(0.5)


def decharger_modele():
    global modele, moteur_pret
    modele = None
    moteur_pret = None
    CACHES_VOIX.clear()
    gc.collect()
    try:
        import torch
        if torch.backends.mps.is_available():
            torch.mps.empty_cache()
    except Exception:  # noqa: BLE001 — meilleur effort de libération mémoire
        pass


# Tests and diagnostics can exercise the HTTP service without loading gigabytes of weights.
if os.environ.get("PKVOICE_SKIP_MODEL_LOAD") != "1":
    threading.Thread(target=charger_modele, args=("voxcpm2",), daemon=True).start()


def convertir_wav(src: Path, dst: Path):
    subprocess.run(
        ["ffmpeg", "-y", "-loglevel", "error", "-i", str(src), "-ar", "16000", "-ac", "1", str(dst)],
        check=True,
    )


def transcrire(wav: Path) -> str:
    moteur_asr = _lire_moteurs_actifs().get("transcription", "whisper")
    if moteur_asr not in {"whisper", "parakeet-redux"}:
        raise RuntimeError("aucun modèle de transcription actif — active Whisper ou Parakeet dans Modèles")
    r = subprocess.run(
        [str(PROJET / ".venv-whisper" / "bin" / "python"), str(SRC / "transcrire.py"), str(wav), moteur_asr],
        capture_output=True, text=True, timeout=600,
        env={**os.environ, "HF_HUB_OFFLINE": "0" if moteur_asr == "parakeet-redux" else "1",
             "TRANSFORMERS_OFFLINE": "0" if moteur_asr == "parakeet-redux" else "1"},
    )
    if r.returncode != 0:
        raise RuntimeError("transcription échouée : " + r.stderr[-400:])
    return r.stdout.strip()


def prechauffer_transcription(moteur: str):
    """« Activer » veut dire prêt : le modèle est réellement chargé dans son
    environnement (poids montés et vérifiés), au lieu d'être seulement coché.
    La transcription tourne dans son propre venv : le chargement s'y fait donc."""
    python = PROJET / ".venv-whisper" / "bin" / "python"
    prechauffages["transcription"] = {"etat": "en_cours", "moteur": moteur}
    if not python.exists():
        prechauffages["transcription"] = {
            "etat": "erreur", "moteur": moteur,
            "erreur": "environnement .venv-whisper absent : réinstalle le modèle depuis Modèles",
        }
        return
    try:
        r = subprocess.run(
            [str(python), str(SRC / "transcrire.py"), "--verifier", moteur],
            capture_output=True, text=True, timeout=900,
            env={**os.environ, "HF_HUB_OFFLINE": "0" if moteur == "parakeet-redux" else "1",
                 "TRANSFORMERS_OFFLINE": "0" if moteur == "parakeet-redux" else "1"},
        )
    except Exception as e:  # noqa: BLE001 — l'erreur est affichée dans l'app
        prechauffages["transcription"] = {"etat": "erreur", "moteur": moteur, "erreur": str(e)[:300]}
        return
    if r.returncode != 0:
        prechauffages["transcription"] = {
            "etat": "erreur", "moteur": moteur,
            "erreur": ((r.stderr or "") + (r.stdout or ""))[-300:] or "chargement impossible",
        }
        return
    prechauffages["transcription"] = {"etat": "pret", "moteur": moteur}


def duree_audio(f: Path) -> float:
    r = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(f)],
        capture_output=True, text=True,
    )
    try:
        return round(float(r.stdout.strip()), 1)
    except ValueError:
        return 0.0


def info_voix(vid: str, wav: Path | None = None) -> dict:
    wav = wav or VOIX / f"ref_{vid}.wav"
    txt = VOIX / f"ref_{vid}.txt"
    source = next(VOIX.glob(f"source_{vid}.*"), None)
    surnom = VOIX / f"nom_{vid}.txt"
    if surnom.exists():
        nom = surnom.read_text(encoding="utf-8").strip()[:60] or (source.name if source else f"voix {vid}")
    else:
        nom = source.name if source else f"voix {vid}"
    return {
        "id": vid,
        "nom": nom,
        "duree": duree_audio(wav),
        "transcript": txt.read_text(encoding="utf-8").strip() if txt.exists() else "",
    }


@app.get("/")
def index():
    return HTMLResponse((WEB / "page.html").read_text(encoding="utf-8"))


@app.get("/api/etat")
def etat():
    return {
        "version": VERSION,
        "modele": modele is not None and moteur_pret == moteur_actif,
        "erreur": erreur_modele,
        "chargement": verrou_chargement.locked(),
        "prechauffage": prechauffages,
        "voix": bool(voix_courante),
        "moteur": moteur_actif,
        "moteurs": list(CHARGEURS),
        "installes": [m["moteur"] for m in (*MOTEURS_CEUR, *MODELES_TELECHARGEABLES.values()) if _est_installe(m["repo"])],
    }


def _cache_modele(repo: str) -> Path:
    return Path.home() / ".cache" / "huggingface" / "hub" / f"models--{repo.replace('/', '--')}"


def _piper_catalogue() -> dict:
    """Catalogue officiel des voix Piper (voices.json, mis en cache HF partagé)."""
    global _piper_catalogue_cache
    if _piper_catalogue_cache is not None:
        return _piper_catalogue_cache
    from huggingface_hub import hf_hub_download

    chemin = hf_hub_download(PIPER_REPO, "voices.json",
                             token=os.environ.get("HF_TOKEN") or None)
    _piper_catalogue_cache = json.loads(Path(chemin).read_text(encoding="utf-8"))
    return _piper_catalogue_cache


def _voix_piper_chargee(vid: str):
    """Voix Piper résidente, chargée une fois (~0,4 s) puis gardée chaude.

    Co-résidence : une génération Piper ne décharge plus le moteur de
    clonage — un livre qui mélange clone (narrateur) et voix Piper
    (personnages) ne paie plus de rechargement de modèle par segment."""
    voix = PIPER_VOIX.get(vid)
    if voix is None:
        from piper import PiperVoice
        voix = PiperVoice.load(_piper_voix_installees()[vid]["onnx"])
        if len(PIPER_VOIX) >= 6:        # cache borné : les voix sont légères
            PIPER_VOIX.pop(next(iter(PIPER_VOIX)))
        PIPER_VOIX[vid] = voix
    return voix


def _piper_voix_installees() -> dict[str, dict]:
    """Voix Piper complètes du cache HF : id -> {onnx, config, taille_mo}.

    Un résidu de téléchargement interrompu (blob .incomplete ou JSON absent)
    ne compte pas comme installé."""
    racine = _cache_modele(PIPER_REPO) / "snapshots"
    if not racine.is_dir():
        return {}
    installes: dict[str, dict] = {}
    for onnx in racine.rglob("*.onnx"):
        vid = onnx.name[: -len(".onnx")]
        config = onnx.with_name(onnx.name + ".json")
        if not config.is_file() or not onnx.resolve().is_file():
            continue
        try:
            taille = onnx.stat().st_size + config.stat().st_size
        except OSError:
            continue
        installes[vid] = {"onnx": str(onnx), "config": str(config),
                          "taille_mo": round(taille / 1_000_000, 1)}
    return installes


def _est_installe(repo: str) -> bool:
    """Vrai si les poids sont en cache : au moins un blob complet > 50 Mo.
    ponytail: heuristique taille — tous ces modèles TTS dépassent 100 Mo de poids.
    Piper et Phonon font exception : leur dépôt de voix est un catalogue
    mutualisé, « installé » signifie « au moins une voix complète téléchargée »."""
    if repo == PIPER_REPO:
        return bool(_piper_voix_installees())
    if repo == PHONON_VOIX_REPO:
        return bool(_phonon_voix_installees())
    blobs = _cache_modele(repo) / "blobs"
    try:
        return any(
            b.stat().st_size > 50_000_000
            for b in blobs.iterdir()
            if b.is_file() and not b.name.endswith(".incomplete")
        )
    except OSError:
        return False


installations: dict[str, dict] = {}   # id -> {"etat": en_cours|pret|erreur, "erreur"?}
prechauffages: dict[str, dict] = {}   # categorie -> {"etat": en_cours|pret|erreur, "moteur", "erreur"?}


def _alias_modeles() -> dict:
    try:
        return json.loads(ALIAS_FILE.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001 — fichier absent ou corrompu : aucun alias
        return {}


def _item_modele(mid: str, moteur: str, repo: str, label: str, taille: str, core: bool, categorie="tts") -> dict:
    item = {
        "id": mid,
        "moteur": moteur,
        "repo": repo,
        "taille": taille,
        "core": core,
        "categorie": categorie,
        # rôle produit : clonage (à partir de ta voix) vs voix prêtes à l'emploi
        "role": "voix_pretes" if moteur in ("piper", "phonon")
                else "clonage" if categorie == "tts" else categorie,
        "resume": RESUMES_MOTEURS.get(moteur, ""),
        "installe": _est_installe(repo),
        "label": _alias_modeles().get(mid) or label,
    }
    item.update(installations.get(mid, {"etat": ""}))
    return item


@app.get("/api/modeles")
def liste_modeles():
    items = [_item_modele(m["id"], m["moteur"], m["repo"], m["label"], m["taille"], True, "tts") for m in MOTEURS_CEUR]
    items += [
        _item_modele(mid, m["moteur"], m["repo"], m["label"], m["taille"], False)
        for mid, m in MODELES_TELECHARGEABLES.items()
    ]
    actifs = _lire_moteurs_actifs()
    for catalogue in (MODELES_ASR, MODELES_CATEGORISATION):
        items.extend(_item_modele(mid, m["moteur"], m["repo"], m["label"], m["taille"], False, m["categorie"])
                     for mid, m in catalogue.items())
    for item in items:
        item["actif"] = (item["moteur"] == moteur_pret if item["categorie"] == "tts"
                         else actifs.get(item["categorie"]) == item["moteur"])
        if item["moteur"] == "laya":
            item["actif"] = laya_local.pret()
    return {"modeles": items}


def _lire_moteurs_actifs():
    try:
        return json.loads((PROJET / "data" / "moteurs_actifs.json").read_text(encoding="utf-8"))
    except Exception:
        return {"transcription": "whisper", "categorisation": "laya"}


@app.post("/api/modeles/{modele_id}/renommer")
def renommer_modele(modele_id: str, req: dict = Body(...)):
    nom = (req.get("nom") or "").strip()[:60]
    if not nom:
        raise HTTPException(400, "nom vide")
    connus = {m["id"] for m in MOTEURS_CEUR} | set(MODELES_TELECHARGEABLES) | set(MODELES_ASR) | set(MODELES_CATEGORISATION)
    if modele_id not in connus:
        raise HTTPException(404, "modèle inconnu")
    alias = _alias_modeles()
    alias[modele_id] = nom
    ALIAS_FILE.parent.mkdir(parents=True, exist_ok=True)
    ALIAS_FILE.write_text(json.dumps(alias, ensure_ascii=False), encoding="utf-8")
    return {"ok": True, "nom": nom}


@app.get("/api/hf/recherche")
def hf_recherche(q: str = "tts voice cloning", limite: int = 20):
    """Recherche sur Hugging Face (pipelines text-to-speech), modèles supportés marqués."""
    try:
        from huggingface_hub import HfApi

        trouves = HfApi(token=os.environ.get("HF_TOKEN") or None).list_models(
            search=q, filter="text-to-speech", sort="downloads", direction=-1, limit=max(1, min(limite, 50))
        )
        return {"resultats": [
            {
                "repo": m.id,
                "telechargements": m.downloads or 0,
                "likes": m.likes or 0,
                "gated": bool(m.gated),
                "moteur": REPOS_SUPPORTES.get(m.id),
            }
            for m in trouves
        ]}
    except Exception as e:  # noqa: BLE001 — réseau/HF indisponible : liste vide + raison
        return {"resultats": [], "erreur": str(e)[:200]}


@app.post("/api/hf/token")
def hf_token(req: dict = Body(...)):
    token = (req.get("token") or "").strip()
    if token and not token.startswith("hf_"):
        raise HTTPException(400, "Un token Hugging Face commence par hf_.")
    if token:
        os.environ["HF_TOKEN"] = token
        TOKEN_FILE.parent.mkdir(parents=True, exist_ok=True)
        TOKEN_FILE.write_text(token + "\n", encoding="utf-8")
        TOKEN_FILE.chmod(0o600)
    else:
        os.environ.pop("HF_TOKEN", None)
        TOKEN_FILE.unlink(missing_ok=True)
    return {"ok": True, **_etat_token_hf()}


def _etat_token_hf() -> dict:
    """État du token HF : enregistré ? valide ? à quel compte appartient-il ?"""
    token = os.environ.get("HF_TOKEN") or None
    compte = ""
    valide = False
    if token:
        try:
            from huggingface_hub import HfApi
            compte = HfApi(token=token).whoami().get("name") or ""
            valide = bool(compte)
        except Exception:  # noqa: BLE001 — token refusé, réseau coupé…
            valide = False
    return {"configure": bool(token), "valide": valide, "compte": compte}


@app.get("/api/hf/token")
def etat_token_hf():
    return _etat_token_hf()


# ------------------------------------------------------------------ voix Piper

@app.get("/api/piper/catalogue")
def piper_catalogue(q: str = "", langue: str = "", seulement_installees: bool = False):
    """Catalogue des voix Piper (177 voix, 30+ langues), avec état de téléchargement."""
    try:
        catalogue = _piper_catalogue()
    except Exception as e:  # noqa: BLE001 — réseau/HF indisponible : liste vide + raison
        return {"voix": [], "erreur": str(e)[:200]}
    installes = _piper_voix_installees()
    q = q.strip().lower()
    langue = langue.strip().lower()
    voix = []
    for vid, meta in catalogue.items():
        code = meta.get("language", {}).get("code", "")
        if langue and not (langue in code.lower()
                           or langue == meta.get("language", {}).get("family", "").lower()
                           or langue in meta.get("language", {}).get("name_native", "").lower()):
            continue
        if seulement_installees and vid not in installes:
            continue
        nom = meta.get("name", vid)
        if q and q not in f"{vid} {nom} {code}".lower():
            continue
        taille = sum(f.get("size_bytes", 0) for f in meta.get("files", {}).values())
        voix.append({
            "id": vid,
            "nom": nom,
            "langue": code,
            "langue_nom": meta.get("language", {}).get("name_native", code),
            "qualite": meta.get("quality", ""),
            "locuteurs": meta.get("num_speakers", 1),
            "locuteur_noms": meta.get("speaker_id_map", {}),
            "taille_mo": round(taille / 1_000_000, 1),
            "telechargee": vid in installes,
        })
    voix.sort(key=lambda v: (v["langue"] != "fr_FR", v["langue"], v["nom"], v["qualite"]))
    return {"voix": voix, "total": len(voix), "installees": len(installes)}


@app.get("/api/piper/voix")
def piper_voix():
    """Voix Piper téléchargées sur ce Mac (métadonnées du catalogue enrichies)."""
    try:
        catalogue = _piper_catalogue()
    except Exception:  # noqa: BLE001 — hors ligne : métadonnées minimales
        catalogue = {}
    voix = []
    for vid, info in sorted(_piper_voix_installees().items()):
        meta = catalogue.get(vid, {})
        voix.append({
            "id": vid,
            "nom": meta.get("name", vid.split("-")[1] if "-" in vid else vid),
            "langue": meta.get("language", {}).get("code", ""),
            "langue_nom": meta.get("language", {}).get("name_native", ""),
            "qualite": meta.get("quality", ""),
            "locuteurs": meta.get("num_speakers", 1),
            "locuteur_noms": meta.get("speaker_id_map", {}),
            "taille_mo": info["taille_mo"],
        })
    return {"voix": voix, "moteur": "piper" if moteur_pret == "piper" else moteur_actif}


def _installer_voix_piper(vid: str):
    cle = f"piper:{vid}"
    try:
        meta = _piper_catalogue()[vid]
        from huggingface_hub import hf_hub_download

        for chemin in meta.get("files", {}):
            hf_hub_download(PIPER_REPO, chemin, token=os.environ.get("HF_TOKEN") or None)
        installations[cle] = {"etat": "pret"}
        print(f">> voix Piper {vid} installée.", flush=True)
    except Exception as e:  # noqa: BLE001 — remonté au client via le catalogue
        installations[cle] = {"etat": "erreur", "erreur": str(e)[:300]}


@app.post("/api/piper/voix/{vid}/installer", status_code=202)
def installer_voix_piper(vid: str):
    if not PIPER_ID_VALIDE.fullmatch(vid):
        raise HTTPException(404, "voix Piper inconnue")
    try:
        connue = vid in _piper_catalogue()
    except Exception as e:  # noqa: BLE001 — catalogue injoignable
        raise HTTPException(503, f"catalogue indisponible : {str(e)[:150]}")
    if not connue:
        raise HTTPException(404, "voix Piper inconnue")
    if vid in _piper_voix_installees():
        return {"ok": True, "installe": True}
    cle = f"piper:{vid}"
    if installations.get(cle, {}).get("etat") != "en_cours":
        installations[cle] = {"etat": "en_cours"}
        threading.Thread(target=_installer_voix_piper, args=(vid,), daemon=True).start()
    return {"ok": True, "etat": "en_cours"}


@app.delete("/api/piper/voix/{vid}")
def supprimer_voix_piper(vid: str):
    """Supprime UNE voix du cache HF (blob + entrée de snapshot), pas le dépôt entier."""
    if any(j.get("etat") in ("attente", "chargement", "generation") for j in jobs.values()):
        raise HTTPException(409, "génération en cours : attends sa fin avant de supprimer")
    installes = _piper_voix_installees()
    if vid not in installes:
        raise HTTPException(404, "voix Piper introuvable dans le cache")
    if moteur_pret == "piper" and isinstance(modele, dict):
        modele.get("voix", {}).pop(vid, None)
    for champ in ("onnx", "config"):
        chemin = Path(installes[vid][champ])
        blob = chemin.resolve()
        chemin.unlink(missing_ok=True)
        if blob.is_file() and blob.parent.name == "blobs":
            blob.unlink()
    dossier = Path(installes[vid]["onnx"]).parent
    for parent in (dossier, dossier.parent, dossier.parent.parent):
        try:
            parent.rmdir()          # ne retire que les dossiers devenus vides
        except OSError:
            break
    installations.pop(f"piper:{vid}", None)
    for apercu in APERCUS.glob(f"{vid}-*.wav"):   # les extraits d'écoute suivent la voix
        apercu.unlink(missing_ok=True)
    return {"ok": True, "supprime": vid}


# Phrases d'aperçu par langue (le préfixe d'une voix Piper porte la langue : fr_FR-… → fr).
_APERCUS_PHRASES = {
    "fr": "Bonjour ! Voici un aperçu de cette voix. Elle lit vos livres à voix haute, avec un rythme naturel et une prononciation soignée.",
    "en": "Hello! This is a preview of this voice. It reads your books aloud with a natural rhythm and clear pronunciation.",
    "de": "Hallo! Dies ist ein Eindruck dieser Stimme. Sie liest Ihre Bücher mit natürlichem Rhythmus vor.",
    "es": "¡Hola! Esta es una muestra de esta voz. Lee sus libros en voz alta con un ritmo natural.",
    "it": "Ciao! Questa è un'anteprima di questa voce. Legge i tuoi libri ad alta voce con un ritmo naturale.",
    "pt": "Olá! Esta é uma amostra desta voz. Lê os seus livros em voz alta com um ritmo natural.",
    "nl": "Hallo! Dit is een voorbeeld van deze stem. Ze leest uw boeken voor met een natuurlijk ritme.",
    "pl": "Cześć! To jest próbka tego głosu. Czyta książki na głos w naturalnym tempie.",
    "ru": "Здравствуйте! Это пример этого голоса. Он читает книги вслух в естественном темпе.",
}
_apercu_verrou = threading.Lock()


@app.get("/api/piper/apercu/{vid}")
def piper_apercu(vid: str, locuteur: int = 0):
    """Extrait d'écoute d'une voix Piper : synthèse courte, mise en cache disque.

    Le premier appel synthétise (~1 s), les suivants resservent le fichier :
    c'est le bouton ▶ des listes de voix (studio, catalogue, modèles)."""
    if not PIPER_ID_VALIDE.fullmatch(vid):
        raise HTTPException(404, "voix Piper inconnue")
    installes = _piper_voix_installees()
    if vid not in installes:
        raise HTTPException(404, "télécharge d'abord cette voix depuis le catalogue")
    locuteur = max(0, min(int(locuteur), 99))
    phrase = _APERCUS_PHRASES.get(vid.split("_", 1)[0], _APERCUS_PHRASES["en"])
    empreinte = hashlib.sha1(f"{vid}|{locuteur}|{phrase}".encode()).hexdigest()[:10]
    cible = APERCUS / f"{vid}-{locuteur}-{empreinte}.wav"
    if not cible.is_file():
        with _apercu_verrou:
            if not cible.is_file():
                import numpy as np
                from piper import PiperVoice, SynthesisConfig

                voix = _voix_piper_chargee(vid)
                config = SynthesisConfig(speaker_id=locuteur or None)
                morceaux = list(voix.synthesize(phrase, config))
                if not morceaux:
                    raise HTTPException(500, "Piper n’a rien synthétisé pour cet aperçu")
                wav = np.concatenate([m.audio_int16_array for m in morceaux])
                sf.write(cible, wav, morceaux[0].sample_rate, subtype="PCM_16")
    return FileResponse(cible, media_type="audio/wav")


# ------------------------------------------------------------------ voix Phonon
# Gradium Phonon (gradium/phonon-40m-fr, ~120 Mo) : voix françaises
# prêtes à l'emploi, sans clonage, co-résidentes comme les voix Piper.
# Chaque voix est un petit fichier de latents (~0,3 Mo, Apache-2.0) du dépôt
# gradium/phonon-voices ; le moteur, lui, est un dépôt gated (CC BY-NC 4.0)
# qui demande token + conditions acceptées — le flux « Token Hugging Face »
# du studio le gère déjà (voir _installer_modele).

_phonon_moteur: tuple | None = None      # (processor, modele, périphérique)
verrou_phonon = threading.Lock()
_phonon_catalogue_cache: list | None = None


def _modele_phonon_source() -> str:
    """Chemin local si les fichiers du modèle sont déjà là, sinon le dépôt HF.

    Le dossier local (data/models/phonon-40m-fr) rend le moteur utilisable
    sans token : ptts lit config.json + poids comme n'importe quel modèle."""
    dossier = PROJET / "data" / "models" / "phonon-40m-fr"
    if (dossier / "config.json").is_file():
        return str(dossier)
    return f"hf://{PHONON_MODELE}"


def _moteur_phonon():
    """Runtime ptts (Rust, sans PyTorch) résident pour les voix Phonon.

    Chargé une fois, réutilisé ensuite : 15–20× le temps réel au chaud,
    normalisation des nombres/symboles par langue incluse, voix du catalogue
    résolues à la demande par nom ou par identifiant."""
    global _phonon_moteur
    if _phonon_moteur is not None:
        return _phonon_moteur
    source = _modele_phonon_source()
    if source.startswith("hf://") and not _est_installe(PHONON_MODELE):
        raise RuntimeError("modèle Phonon FR non installé — onglet Modèles → Phonon FR → Installer")
    with verrou_phonon:
        if _phonon_moteur is None:
            import ptts

            _phonon_moteur = ptts.TTS(source, lang="fr")
            print(f">> moteur Phonon ptts prêt ({source}).", flush=True)
    return _phonon_moteur


def _liberer_phonon():
    """Décharge le moteur Phonon résident (suppression du modèle, test)."""
    global _phonon_moteur
    with verrou_phonon:
        _phonon_moteur = None
        PHONON_VOIX.clear()
    gc.collect()


def _synthese_phonon(texte: str, vid: str) -> tuple:
    """Un texte en audio Phonon 24 kHz : texte + voix → (wav float32, sample_rate).

    `vid` est un identifiant du catalogue gradium/phonon-voices : ptts le
    résout (nom ou identifiant) et ne télécharge que cette voix."""
    tts = _moteur_phonon()
    try:
        pcm = tts.synth(texte, voice=vid)
    except Exception:  # noqa: BLE001 — voix inconnue de ptts : voix du checkpoint
        pcm = tts.synth(texte)
    return pcm, tts.sample_rate


def _phonon_catalogue() -> list[dict]:
    """Catalogue officiel des voix Phonon (voices.jsonl, cache HF partagé)."""
    global _phonon_catalogue_cache
    if _phonon_catalogue_cache is not None:
        return _phonon_catalogue_cache
    from huggingface_hub import hf_hub_download

    chemin = hf_hub_download(PHONON_VOIX_REPO, "voices.jsonl",
                             token=os.environ.get("HF_TOKEN") or None)
    _phonon_catalogue_cache = [json.loads(ligne) for ligne in
                               Path(chemin).read_text(encoding="utf-8").splitlines() if ligne.strip()]
    return _phonon_catalogue_cache


_PHONON_LANGUES = {"fr": "Français", "en": "English", "de": "Deutsch",
                   "es": "Español", "pt": "Português"}


def _phonon_voix_installees() -> dict[str, dict]:
    """Voix Phonon complètes du cache HF : id -> {safetensors, taille_mo}."""
    racine = _cache_modele(PHONON_VOIX_REPO) / "snapshots"
    if not racine.is_dir():
        return {}
    installes: dict[str, dict] = {}
    for st in racine.rglob("voices/*.safetensors"):
        if not st.resolve().is_file():
            continue          # blob .incomplete : pas une voix installée
        vid = st.name[: -len(".safetensors")]
        try:
            taille = st.stat().st_size
        except OSError:
            continue
        installes[vid] = {"safetensors": str(st), "taille_mo": round(taille / 1_000_000, 1)}
    return installes


def _meta_phonon(vid: str) -> dict:
    return next((v for v in _phonon_catalogue() if v.get("voice_id") == vid), {})


@app.get("/api/phonon/catalogue")
def phonon_catalogue(q: str = "", langue: str = "", seulement_installees: bool = False):
    """Catalogue des voix Phonon (102 voix, 5 langues, 15 françaises)."""
    try:
        catalogue = _phonon_catalogue()
    except Exception as e:  # noqa: BLE001 — réseau/HF indisponible : liste vide + raison
        return {"voix": [], "erreur": str(e)[:200]}
    installes = _phonon_voix_installees()
    q = q.strip().lower()
    langue = langue.strip().lower().replace("_", "-")
    voix = []
    for meta in catalogue:
        if langue and langue not in (meta.get("language", ""), meta.get("locale", "")):
            continue
        if seulement_installees and meta.get("voice_id") not in installes:
            continue
        nom = meta.get("name", meta["voice_id"])
        if q and q not in f"{nom} {meta.get('description', '')} {meta.get('language', '')}".lower():
            continue
        voix.append({
            "id": meta["voice_id"],
            "nom": nom,
            "langue": meta.get("locale", meta.get("language", "")).replace("-", "_"),
            "langue_nom": _PHONON_LANGUES.get(meta.get("language", ""), meta.get("language", "")),
            "genre": {"female": "femme", "male": "homme"}.get(meta.get("gender", ""), "inconnu"),
            "age": meta.get("age", ""),
            "description": meta.get("description", ""),
            "taille_mo": 0.3,
            "telechargee": meta["voice_id"] in installes,
        })
    voix.sort(key=lambda v: (not v["langue"].startswith("fr"), v["langue"], v["nom"]))
    return {"voix": voix, "total": len(voix), "installees": len(installes)}


@app.get("/api/phonon/voix")
def phonon_voix():
    """Voix Phonon téléchargées sur ce Mac (métadonnées du catalogue)."""
    try:
        catalogue = {v.get("voice_id"): v for v in _phonon_catalogue()}
    except Exception:  # noqa: BLE001 — hors ligne : métadonnées minimales
        catalogue = {}
    voix = []
    for vid, info in sorted(_phonon_voix_installees().items()):
        meta = catalogue.get(vid, {})
        voix.append({
            "id": vid,
            "nom": meta.get("name", vid),
            "langue": meta.get("locale", meta.get("language", "")).replace("-", "_"),
            "langue_nom": _PHONON_LANGUES.get(meta.get("language", ""), meta.get("language", "")),
            "genre": {"female": "femme", "male": "homme"}.get(meta.get("gender", ""), "inconnu"),
            "age": meta.get("age", ""),
            "description": meta.get("description", ""),
            "taille_mo": info["taille_mo"],
        })
    return {"voix": voix, "moteur": "phonon" if moteur_pret == "phonon" else moteur_actif,
            "telechargement": dict(PHONON_DL)}


def _installer_voix_phonon(vid: str):
    cle = f"phonon:{vid}"
    try:
        if not _meta_phonon(vid):
            raise RuntimeError("voix Phonon inconnue")
        from huggingface_hub import hf_hub_download

        hf_hub_download(PHONON_VOIX_REPO, f"voices/{vid}.safetensors",
                        token=os.environ.get("HF_TOKEN") or None)
        installations[cle] = {"etat": "pret"}
        print(f">> voix Phonon {vid} installée.", flush=True)
    except Exception as e:  # noqa: BLE001 — remonté au client via le catalogue
        installations[cle] = {"etat": "erreur", "erreur": str(e)[:300]}


@app.post("/api/phonon/voix/{vid}/installer", status_code=202)
def installer_voix_phonon(vid: str):
    if not PHONON_ID_VALIDE.fullmatch(vid):
        raise HTTPException(404, "voix Phonon inconnue")
    try:
        connue = bool(_meta_phonon(vid))
    except Exception as e:  # noqa: BLE001 — catalogue injoignable
        raise HTTPException(503, f"catalogue indisponible : {str(e)[:150]}")
    if not connue:
        raise HTTPException(404, "voix Phonon inconnue")
    if vid in _phonon_voix_installees():
        return {"ok": True, "installe": True}
    cle = f"phonon:{vid}"
    if installations.get(cle, {}).get("etat") != "en_cours":
        installations[cle] = {"etat": "en_cours"}
        threading.Thread(target=_installer_voix_phonon, args=(vid,), daemon=True).start()
    return {"ok": True, "etat": "en_cours"}


@app.delete("/api/phonon/voix/{vid}")
def supprimer_voix_phonon(vid: str):
    """Supprime UNE voix Phonon du cache HF (blob + entrée de snapshot)."""
    if any(j.get("etat") in ("attente", "chargement", "generation") for j in jobs.values()):
        raise HTTPException(409, "génération en cours : attends sa fin avant de supprimer")
    installes = _phonon_voix_installees()
    if vid not in installes:
        raise HTTPException(404, "voix Phonon introuvable dans le cache")
    PHONON_VOIX.pop(vid, None)
    chemin = Path(installes[vid]["safetensors"])
    blob = chemin.resolve()
    chemin.unlink(missing_ok=True)
    if blob.is_file() and blob.parent.name == "blobs":
        blob.unlink()
    for parent in (chemin.parent, chemin.parent.parent):
        try:
            parent.rmdir()          # ne retire que les dossiers devenus vides
        except OSError:
            break
    installations.pop(f"phonon:{vid}", None)
    for apercu in APERCUS.glob(f"phonon-{vid}-*.wav"):   # les extraits suivent la voix
        apercu.unlink(missing_ok=True)
    return {"ok": True, "supprime": vid}


@app.get("/api/phonon/apercu/{vid}")
def phonon_apercu(vid: str):
    """Extrait d'écoute d'une voix Phonon (~1 s après montage du moteur)."""
    if not PHONON_ID_VALIDE.fullmatch(vid):
        raise HTTPException(404, "voix Phonon inconnue")
    if vid not in _phonon_voix_installees():
        raise HTTPException(404, "télécharge d'abord cette voix depuis le catalogue")
    phrase = _APERCUS_PHRASES["fr"]
    # la clé inclut le checkpoint : un aperçu produit par un autre modèle
    # (test, ancienne version) ne doit JAMAIS être resservi sous cette voix.
    empreinte = hashlib.sha1(f"{PHONON_MODELE}|phonon|{vid}|{phrase}".encode()).hexdigest()[:10]
    cible = APERCUS / f"phonon-{vid}-{empreinte}.wav"
    if not cible.is_file():
        with _apercu_verrou:
            if not cible.is_file():
                try:
                    wav, sample_rate = _synthese_phonon(phrase, vid)
                except RuntimeError as e:
                    raise HTTPException(409, str(e)[:300])
                sf.write(cible, wav, sample_rate, subtype="PCM_16")
    return FileResponse(cible, media_type="audio/wav")

# --------------------------------------------------- attribution automatique

# Genre deviné des voix Piper : les noms de locuteurs français sont parlants.
_GENRES_PIPER = {
    "siwis": "femme", "tom": "homme", "gilles": "homme", "upmc": "inconnu",
    "jessica": "femme", "pierre": "homme", "sophie": "femme", "marie": "femme",
    "lea": "femme", "léa": "femme", "paul": "homme", "jean": "homme",
}


def _genre_piper(voix_id: str, locuteur: str = "") -> str:
    nom = (locuteur or "").strip().lower()
    if nom in _GENRES_PIPER:
        return _GENRES_PIPER[nom]
    base = voix_id.split("-", 1)[1].split("-", 1)[0].lower() if "-" in voix_id else voix_id.lower()
    return _GENRES_PIPER.get(base, "inconnu")


def _candidats_voix() -> list[dict]:
    """Voix disponibles pour l'attribution automatique : clones, Piper, Phonon.

    Une voix Piper multi-locuteurs devient un candidat par locuteur, avec le
    genre deviné d'après son nom (jessica → femme, pierre → homme). Le
    catalogue Phonon porte le genre de chaque voix : pas de devinette."""
    candidats = [{"ref": v["id"], "nom": v.get("nom") or v["id"], "genre": "inconnu", "famille": "clone"}
                 for v in liste_voix()["voix"]]
    for vid, info in sorted(_piper_voix_installees().items()):
        noms: dict[str, int] = {}
        try:
            noms = json.loads(Path(info["config"]).read_text(encoding="utf-8")).get("speaker_id_map") or {}
        except (OSError, json.JSONDecodeError, TypeError):
            noms = {}
        base = vid.split("-", 1)[1].split("-", 1)[0] if "-" in vid else vid
        if len(noms) > 1:
            for nom, ident in sorted(noms.items(), key=lambda item: item[1]):
                candidats.append({"ref": f"piper:{vid}:{ident}", "nom": f"{base} · {nom}",
                                  "genre": _genre_piper(vid, nom), "famille": "piper"})
        else:
            candidats.append({"ref": f"piper:{vid}", "nom": base,
                              "genre": _genre_piper(vid), "famille": "piper"})
    try:
        catalogue_phonon = {v["voice_id"]: v for v in _phonon_catalogue()}
    except Exception:  # noqa: BLE001 — catalogue injoignable : genre inconnu
        catalogue_phonon = {}
    for vid in sorted(_phonon_voix_installees()):
        meta = catalogue_phonon.get(vid, {})
        candidats.append({"ref": f"phonon:{vid}", "nom": f"{meta.get('name', vid)} · Phonon",
                          "genre": {"female": "femme", "male": "homme"}.get(meta.get("gender", ""), "inconnu"),
                          "famille": "phonon"})
    return candidats


def _attribution_auto(projet: dict) -> dict:
    """Attribue une voix aux rôles qui n'en ont pas : genre d'abord, réutilisation en dernier recours.

    Le narrateur passe en premier, puis les personnages par importance. Une
    association manuelle est conservée et réserve sa voix ; une association
    posée par une précédente automatisation est recalculée."""
    cast = projet.get("cast") or []
    assigns = dict(projet.get("voix_assignees") or {})
    candidats = _candidats_voix()
    if not cast or not candidats:
        return {"attribues": 0, "reutilisations": 0, "manquants": len(cast)}
    auto = set(projet.get("auto_assigne") or [])
    for role in cast:                         # l'automatisation refait ses propres choix
        if role["id"] in auto:
            assigns.pop(role["id"], None)
    manuels = {rid for rid in assigns}        # ce qui reste est un réglage manuel
    ordre = {"principal": 0, "secondaire": 1, "figurant": 2}
    roles = sorted(cast, key=lambda r: (0 if r.get("role") == "narrateur" else 1,
                                        ordre.get(r.get("importance", "secondaire"), 1)))
    utilises: dict[str, int] = {}
    for role in cast:
        ref = assigns.get(role.get("id"))
        if ref:
            utilises[ref] = utilises.get(ref, 0) + 1
    attribues = reutilisations = 0
    for role in roles:
        if assigns.get(role.get("id")):
            continue
        genre = role.get("genre", "indetermine")
        libres = [c for c in candidats if c["ref"] not in utilises]
        choix = None
        reutilise = False
        if genre != "indetermine":
            choix = next((c for c in libres if c["genre"] == genre), None)
        if choix is None:
            choix = next((c for c in libres if c["genre"] == "inconnu"), None)
        if choix is None and genre != "indetermine":
            # pas de voix libre du bon genre : mieux vaut réutiliser une voix du
            # bon genre (la moins sollicitée) que trahir le genre du personnage
            pool = [c for c in candidats if c["genre"] == genre]
            if pool:
                choix = min(pool, key=lambda c: utilises.get(c["ref"], 0))
                reutilise = True
        if choix is None:
            choix = next((c for c in libres), None)
        if choix is None:
            choix = min(candidats, key=lambda c: utilises.get(c["ref"], 0))
            reutilise = True
        assigns[role["id"]] = choix["ref"]
        utilises[choix["ref"]] = utilises.get(choix["ref"], 0) + 1
        if reutilise:
            reutilisations += 1
        else:
            attribues += 1
    projet["voix_assignees"] = assigns
    projet["auto_assigne"] = sorted(rid for rid in assigns if rid not in manuels)
    return {"attribues": attribues, "reutilisations": reutilisations, "manquants": 0}


@app.get("/api/audios")
def liste_audios():
    fichiers = sorted(SORTIES.glob("*.wav"), key=lambda f: f.stat().st_mtime, reverse=True)
    return {"audios": [{"nom": f.name, "duree": duree_audio(f), "taille": f.stat().st_size,
                         "transcript": f.with_suffix('.txt').read_text(encoding='utf-8') if f.with_suffix('.txt').exists() else ""} for f in fichiers]}


def _modele_catalogue(modele_id: str):
    return (MODELES_TELECHARGEABLES.get(modele_id) or MODELES_ASR.get(modele_id)
            or MODELES_CATEGORISATION.get(modele_id)
            or next((m for m in MOTEURS_CEUR if m["id"] == modele_id), None))


def _diagnostic_gated(repo: str, erreur: str) -> dict:
    """Explique précisément ce qui bloque l’accès à un dépôt protégé.

    Distingue : pas de token · token invalide · conditions non acceptées par
    ce compte · accès autorisé mais téléchargement en échec. Les liens sont
    renvoyés pour être rendus cliquables dans l’app."""
    token = os.environ.get("HF_TOKEN") or None
    compte = ""
    acces = None
    try:
        from huggingface_hub import HfApi

        api = HfApi(token=token)
        if token:
            try:
                compte = api.whoami().get("name") or ""
            except Exception:  # noqa: BLE001 — token invalide/expiré
                compte = ""
            if compte:
                try:
                    api.model_info(repo)
                    acces = True
                except Exception:  # noqa: BLE001 — conditions non acceptées par ce compte
                    acces = False
    except Exception:  # noqa: BLE001 — hors ligne : diagnostic minimal
        pass
    if not token:
        msg = ("Ce modèle est protégé sur Hugging Face : aucun token n’est enregistré. "
               "Ouvre la page du modèle et clique « Agree and access repository », crée un token "
               "Read, colle-le dans « Token Hugging Face » (ci-dessus), enregistre, puis reclique Installer.")
    elif not compte:
        msg = ("Le token Hugging Face enregistré n’est pas valide ou a expiré. "
               "Crée un token Read, colle-le dans « Token Hugging Face », puis reclique Installer.")
    elif acces is False:
        msg = (f"Ton token est bien enregistré (compte {compte}), mais ce compte n’a pas encore "
               "accepté les conditions du modèle : ouvre la page du dépôt, clique "
               "« Agree and access repository » avec ce même compte, puis reclique Installer.")
    elif acces:
        msg = (f"Token enregistré (compte {compte}) et accès au modèle autorisé, "
               f"mais le téléchargement a échoué : {erreur[:200]}")
    else:
        msg = ("Token enregistré, mais l’accès au modèle n’a pas pu être vérifié (réseau ?). "
               "Accepte les conditions sur la page du dépôt, puis réessaie.")
    lien_modele = f"https://huggingface.co/{repo}"
    lien_token = "https://huggingface.co/settings/tokens"
    # les URL restent aussi dans le texte : les notifications de l'app ne sont
    # pas cliquables, seul le guide de la carte Modèles rend des liens.
    msg = f"{msg} · Page du modèle : {lien_modele} · Tokens : {lien_token}"
    return {"erreur": msg[:700], "aide": "gated", "compte_hf": compte,
            "lien_modele": lien_modele, "lien_token": lien_token}


# Suivi du téléchargement des voix FR : l'app affiche « 4/15 voix… »
PHONON_DL: dict[str, object] = {"actif": False, "faits": 0, "total": 0}


def _installer_voix_phonon_fr():
    """Télécharge les 15 voix françaises du catalogue (≈4,5 Mo en tout).

    Les voix sont minuscules : on ne fait pas cliquer 15 fois, le modèle
    installé les apporte toutes (les autres langues restent à la carte)."""
    try:
        installes = _phonon_voix_installees()
        manquantes = [v["voice_id"] for v in _phonon_catalogue()
                      if v.get("language") == "fr" and v["voice_id"] not in installes]
        if not manquantes:
            PHONON_DL.update({"actif": False, "faits": 0, "total": 0})
            return
        from huggingface_hub import hf_hub_download

        PHONON_DL.update({"actif": True, "faits": 0, "total": len(manquantes)})
        for vid in manquantes:
            hf_hub_download(PHONON_VOIX_REPO, f"voices/{vid}.safetensors",
                            token=os.environ.get("HF_TOKEN") or None)
            PHONON_DL["faits"] = int(PHONON_DL["faits"]) + 1
        print(f">> {len(manquantes)} voix Phonon FR installées avec le modèle.", flush=True)
    except Exception as e:  # noqa: BLE001 — le modèle reste installé, les voix réessayeront
        print(f">> voix Phonon FR non téléchargées : {e}", flush=True)
    finally:
        PHONON_DL["actif"] = False


_phonon_topup_en_cours = False


def _assurer_voix_phonon_fr():
    """Rattrape les voix FR manquantes en arrière-plan (modèle déjà installé)."""
    global _phonon_topup_en_cours
    if _phonon_topup_en_cours:
        return
    try:
        installes = _phonon_voix_installees()
        manquantes = [v for v in _phonon_catalogue()
                      if v.get("language") == "fr" and v["voice_id"] not in installes]
    except Exception:  # noqa: BLE001 — catalogue injoignable : rien à rattraper
        return
    if not manquantes:
        return
    _phonon_topup_en_cours = True

    def tache():
        global _phonon_topup_en_cours
        try:
            _installer_voix_phonon_fr()
        finally:
            _phonon_topup_en_cours = False

    threading.Thread(target=tache, daemon=True).start()


def _installer_modele(modele_id: str):
    m = _modele_catalogue(modele_id)
    try:
        for paquet, module in m.get("paquets", ()):
            if importlib.util.find_spec(module) is None:
                if shutil.which("uv") is None:
                    raise RuntimeError("uv introuvable : relance install.sh")
                # voxcpm : la référence testée est le dépôt vendored (même commande
                # qu'install.sh). L'editable PyPI ne répare pas une installation
                # cassée par un déplacement du dossier (third_party -> vendor).
                vendore = PROJET / "vendor" / "VoxCPM"
                editable = paquet == "voxcpm" and (vendore / "pyproject.toml").exists()
                python = PROJET / m.get("environnement", ".venv") / "bin" / "python"
                args = ["uv", "pip", "install", "--python", str(python)]
                args += ["-e", str(vendore)] if editable else [paquet]
                r = subprocess.run(args, capture_output=True, text=True)
                if r.returncode != 0:
                    raise RuntimeError((r.stderr or r.stdout)[-300:])
                # le serveur tourne déjà : sans ça, l'import peut rester aveugle
                # au paquet fraîchement installé (caches de finders).
                importlib.invalidate_caches()
        if not m.get("sans_poids") and not _est_installe(m["repo"]):
            from huggingface_hub import snapshot_download

            snapshot_download(m["repo"], token=os.environ.get("HF_TOKEN") or None,
                              allow_patterns=m.get("instantane_motifs"))
        if m["moteur"] == "phonon":
            _installer_voix_phonon_fr()      # les 15 voix FR voyagent avec le modèle
        installations[modele_id] = {"etat": "pret"}
        print(f">> modèle {m['label']} installé.", flush=True)
    except Exception as e:  # noqa: BLE001 — remonté au client via /api/modeles
        msg = str(e)
        if "restricted" in msg or "gated" in msg or "401" in msg or "403" in msg:
            installations[modele_id] = {"etat": "erreur", **_diagnostic_gated(m["repo"], msg)}
        else:
            installations[modele_id] = {"etat": "erreur", "erreur": msg[:300], "aide": ""}


@app.post("/api/modeles/{modele_id}/installer", status_code=202)
def installer_modele(modele_id: str):
    m = _modele_catalogue(modele_id)
    if not m:
        raise HTTPException(404, "modèle inconnu")
    dependances_manquantes = any(
        importlib.util.find_spec(module) is None for _, module in m.get("paquets", ())
    )
    if _est_installe(m["repo"]) and not dependances_manquantes:
        return {"ok": True, "installe": True}
    if installations.get(modele_id, {}).get("etat") != "en_cours":
        installations[modele_id] = {"etat": "en_cours"}
        threading.Thread(target=_installer_modele, args=(modele_id,), daemon=True).start()
    return {"ok": True, "etat": "en_cours"}


@app.delete("/api/modeles/{modele_id}")
def supprimer_modele(modele_id: str):
    """Supprime uniquement le dépôt Hugging Face correspondant au modèle choisi."""
    m = _modele_catalogue(modele_id)
    if not m:
        raise HTTPException(404, "modèle inconnu")
    if installations.get(modele_id, {}).get("etat") == "en_cours":
        raise HTTPException(409, "installation en cours : attends sa fin avant de supprimer")
    if verrou_chargement.locked():
        raise HTTPException(409, "chargement en cours : attends sa fin avant de supprimer")
    if any(j.get("etat") in ("attente", "chargement", "generation") for j in jobs.values()):
        raise HTTPException(409, "génération en cours : attends sa fin avant de supprimer")
    if moteur_pret == m["moteur"]:
        decharger_modele()
    if m["moteur"] == "phonon":
        _liberer_phonon()          # le moteur Phonon vit à côté : à libérer soi-même
    cache = _cache_modele(m["repo"])
    if cache.exists():
        shutil.rmtree(cache)
    installations.pop(modele_id, None)
    return {"ok": True, "supprime": m["repo"]}


@app.post("/api/modeles/{modele_id}/activer", status_code=202)
def activer_modele(modele_id: str):
    global moteur_asr
    m = _modele_catalogue(modele_id)
    if not m:
        raise HTTPException(404, "modèle inconnu")
    categorie = m.get("categorie", "tts")
    if not _est_installe(m["repo"]):
        raise HTTPException(409, "installe d'abord ce modèle")
    if categorie == "tts":
        return changer_moteur({"moteur": m["moteur"]})
    actifs = _lire_moteurs_actifs()
    actifs[categorie] = m["moteur"]
    chemin = PROJET / "data" / "moteurs_actifs.json"
    chemin.parent.mkdir(parents=True, exist_ok=True)
    chemin.write_text(json.dumps(actifs), encoding="utf-8")
    if categorie == "transcription":
        moteur_asr = m["moteur"]
        threading.Thread(target=prechauffer_transcription, args=(m["moteur"],), daemon=True).start()
        return {"ok": True, "moteur": moteur_asr}
    if m["moteur"] == "laya":
        return laya_local.charger_en_fond()
    raise HTTPException(400, "catégoriseur non pris en charge")


@app.post("/api/modeles/{modele_id}/desactiver")
def desactiver_modele(modele_id: str):
    """Éteint un modèle actif : le moteur TTS est déchargé, les autres
    catégories repassent à « aucun modèle actif » (transcription comprise)."""
    global moteur_asr, moteur_eteint
    m = _modele_catalogue(modele_id)
    if not m:
        raise HTTPException(404, "modèle inconnu")
    categorie = m.get("categorie", "tts")
    if categorie == "tts":
        if any(j.get("etat") in ("attente", "chargement", "generation") for j in jobs.values()):
            raise HTTPException(409, "une génération est en cours : réessaie après")
        decharger_modele()
        moteur_eteint = True         # éteint veut dire éteint : pas de bascule implicite
        return {"ok": True, "moteur": None}
    actifs = _lire_moteurs_actifs()
    if actifs.get(categorie) == m["moteur"]:
        actifs[categorie] = None
        chemin = PROJET / "data" / "moteurs_actifs.json"
        chemin.parent.mkdir(parents=True, exist_ok=True)
        chemin.write_text(json.dumps(actifs), encoding="utf-8")
        if categorie == "transcription":
            moteur_asr = None
            prechauffages.pop("transcription", None)
        if m["moteur"] == "laya":
            laya_local.decharger()
    return {"ok": True}


@app.post("/api/moteur", status_code=202)
def changer_moteur(req: dict = Body(...)):
    global moteur_eteint
    moteur = req.get("moteur")
    if moteur not in CHARGEURS:
        raise HTTPException(400, "moteur inconnu")
    if moteur == moteur_actif and (modele is not None or verrou_chargement.locked()):
        return {"ok": True, "moteur": moteur}
    if any(j.get("etat") in ("attente", "chargement", "generation") for j in jobs.values()):
        raise HTTPException(409, "une génération est en cours : réessaie après")
    moteur_eteint = False
    decharger_modele()
    threading.Thread(target=charger_modele, args=(moteur,), daemon=True).start()
    return {"ok": True, "moteur": moteur}


@app.post("/api/chargement/annuler")
def annuler_chargement():
    """Abandonne le chargement courant côté application sans supprimer ses poids."""
    global moteur_actif, erreur_modele
    if not verrou_chargement.locked() and modele is not None:
        return {"ok": True, "etat": "pret"}
    moteur_actif = "__cancelled__"
    erreur_modele = "Chargement annulé par l’utilisateur."
    decharger_modele()
    return {"ok": True, "etat": "annule"}

def programmer_arret():
    """Laisse la réponse HTTP partir avant d'arrêter Uvicorn."""
    time.sleep(0.25)
    if serveur_http is not None:
        serveur_http.should_exit = True


@app.post("/api/arreter", status_code=202)
def arreter_studio():
    if serveur_http is None:
        raise HTTPException(503, "serveur en cours d'initialisation")
    threading.Thread(target=programmer_arret, daemon=True).start()
    return {"etat": "arret_en_cours"}


@app.get("/api/voix")
def liste_voix():
    """Bibliothèque persistée dans data/voix, la plus récente d'abord."""
    refs = sorted(VOIX.glob("ref_*.wav"), key=lambda f: f.stat().st_mtime, reverse=True)
    return {"voix": [info_voix(w.stem[4:], w) for w in refs]}


@app.post("/api/voix/{vid}/choisir")
def choisir_voix(vid: str):
    wav = VOIX / f"ref_{vid}.wav"
    if not wav.exists():
        raise HTTPException(404, "voix inconnue")
    infos = info_voix(vid, wav)
    voix_courante.clear()
    voix_courante.update({"id": vid, "wav": wav, "transcript": infos["transcript"], "source": infos["nom"]})
    return {"ok": True, **infos}


@app.get("/api/voix/{vid}/wav")
def voix_wav(vid: str):
    f = VOIX / f"ref_{vid}.wav"
    if not f.exists():
        raise HTTPException(404, "voix inconnue")
    return FileResponse(f, media_type="audio/wav")


@app.post("/api/voix/{vid}/renommer")
def renommer_voix(vid: str, req: dict = Body(...)):
    nom = (req.get("nom") or "").strip()[:60]
    if not nom:
        raise HTTPException(400, "nom vide")
    if not (VOIX / f"ref_{vid}.wav").exists():
        raise HTTPException(404, "voix inconnue")
    (VOIX / f"nom_{vid}.txt").write_text(nom, encoding="utf-8")
    return {"ok": True, "nom": nom}


@app.delete("/api/voix/{vid}")
def supprimer_voix(vid: str):
    if any(j.get("etat") in ("attente", "chargement", "generation") for j in jobs.values()):
        raise HTTPException(409, "génération en cours : attends sa fin avant de supprimer une voix")
    fichiers = list(VOIX.glob(f"*_{vid}.*"))
    if not fichiers:
        raise HTTPException(404, "voix inconnue")
    if voix_courante.get("id") == vid:
        voix_courante.clear()
    for f in fichiers:
        f.unlink()
    return {"ok": True}


@app.post("/api/voix")
def definir_voix(audio: UploadFile = File(...)):
    brut = audio.file.read()
    if not brut:
        raise HTTPException(400, "fichier audio vide")
    h = hashlib.md5(brut).hexdigest()[:12]
    nom = audio.filename or "enregistrement.webm"
    src = VOIX / f"source_{h}{Path(nom).suffix or '.webm'}"
    src.write_bytes(brut)
    wav = VOIX / f"ref_{h}.wav"
    txt = VOIX / f"ref_{h}.txt"
    try:
        convertir_wav(src, wav)
    except (subprocess.CalledProcessError, FileNotFoundError) as exc:
        src.unlink(missing_ok=True)
        wav.unlink(missing_ok=True)
        raise HTTPException(400, "Conversion audio impossible : vérifie le fichier et l’installation de ffmpeg.") from exc
    if txt.exists():                      # transcript persistant : pas de 2e ASR
        transcripts[h] = txt.read_text(encoding="utf-8").strip()
    elif h not in transcripts:
        try:
            transcripts[h] = transcrire(wav)
        except Exception as exc:
            raise HTTPException(503, str(exc)[:500]) from exc
        txt.write_text(transcripts[h], encoding="utf-8")
    surnom = VOIX / f"nom_{h}.txt"
    if not surnom.exists():
        surnom.write_text(Path(nom).stem[:60], encoding="utf-8")
    voix_courante.clear()
    voix_courante.update({"id": h, "wav": wav, "transcript": transcripts[h], "source": nom})
    return {"id": h, "transcript": transcripts[h], "duree": duree_audio(wav), "source": nom}


def _cible_implicite(voix_prete: bool) -> str | None:
    """Moteur de clonage à charger automatiquement pour cette génération.

    Les voix prêtes à l'emploi (Piper, Phonon) sont co-résidentes (cache à
    part) : leur génération ne bascule plus rien et ne décharge plus le
    moteur de clonage. Un clone alors que le moteur de clonage n'est pas
    prêt → chargement du dernier moteur de clonage utilisé (moteur_lourd),
    sans rien décharger."""
    if voix_prete:
        return None
    if moteur_pret != moteur_lourd and moteur_lourd in CHARGEURS:
        return moteur_lourd
    return None


@app.post("/api/generer")
def lancer_generation(req: dict = Body(...)):
    texte = (req.get("texte") or "").strip()
    if not texte:
        raise HTTPException(400, "texte vide")
    try:
        vitesse = float(req.get("vitesse") or 1.0)
    except (TypeError, ValueError):
        raise HTTPException(400, "vitesse invalide")
    if not (VITESSE_MIN <= vitesse <= VITESSE_MAX):
        raise HTTPException(400, f"vitesse entre {VITESSE_MIN} et {VITESSE_MAX}")
    try:
        tonalite = float(req.get("tonalite") or 0.0)
    except (TypeError, ValueError):
        raise HTTPException(400, "tonalité invalide")
    if not (TONALITE_MIN <= tonalite <= TONALITE_MAX):
        raise HTTPException(400, f"tonalité entre {TONALITE_MIN:g} et {TONALITE_MAX:g} demi-tons")
    reference = None
    piper = None
    phonon = None
    piper_voix = str(req.get("piper_voix") or "")
    if piper_voix:
        if not PIPER_ID_VALIDE.fullmatch(piper_voix) or piper_voix not in _piper_voix_installees():
            raise HTTPException(400, "voix Piper inconnue ou non téléchargée — choisis-en une dans le catalogue")
        locuteur = req.get("piper_locuteur")
        if locuteur is not None:
            try:
                locuteur = int(locuteur)
            except (TypeError, ValueError):
                raise HTTPException(400, "locuteur invalide")
            else:
                if locuteur < 0:
                    raise HTTPException(400, "locuteur invalide")
        piper = {"voix": piper_voix, "locuteur": locuteur}
    else:
        phonon_voix = str(req.get("phonon_voix") or "")
        if phonon_voix:
            if not PHONON_ID_VALIDE.fullmatch(phonon_voix) or phonon_voix not in _phonon_voix_installees():
                raise HTTPException(400, "voix Phonon inconnue ou non téléchargée — choisis-en une dans le catalogue")
            phonon = {"voix": phonon_voix}
        elif req.get("reference_id") or voix_courante:
            reference_id = str(req.get("reference_id") or "")
            if reference_id:
                if not re.fullmatch(r"[a-f0-9]{12,64}", reference_id):
                    raise HTTPException(400, "identifiant de voix invalide")
                fichier_ref = VOIX / f"ref_{reference_id}.wav"
                if not fichier_ref.exists():
                    raise HTTPException(404, "voix de bibliothèque introuvable")
                infos_ref = info_voix(reference_id, fichier_ref)
                reference = {"id": reference_id, "wav": fichier_ref,
                             "transcript": infos_ref["transcript"], "source": infos_ref["nom"]}
            else:
                reference = dict(voix_courante)
        elif moteur_actif == "piper":
            raise HTTPException(400, "aucune voix Piper sélectionnée — choisis-en une dans le catalogue")
        elif moteur_actif == "phonon":
            raise HTTPException(400, "aucune voix Phonon sélectionnée — choisis-en une dans le catalogue")
        else:
            raise HTTPException(400, "aucune voix définie : choisis ou enregistre un audio d'abord")
    voix_prete = bool(piper or phonon)
    if erreur_modele and not voix_prete and moteur_pret is None:
        raise HTTPException(503, f"Le modèle n’a pas pu être chargé : {erreur_modele}")
    if moteur_eteint:
        raise HTTPException(409, "aucun moteur n’est chargé — active un modèle dans l’onglet Modèles")
    if any(j.get("etat") in ("attente", "chargement", "generation") for j in jobs.values()):
        raise HTTPException(409, "une génération est déjà en cours")
    cible = _cible_implicite(voix_prete)
    if cible and not verrou_gen.locked():
        # le moteur de clonage manque : chargement en arrière-plan, sans
        # rien décharger — les voix prêtes restent résidentes à côté, un
        # livre qui mélange clone et voix du catalogue ne recharge plus à
        # chaque segment. Jamais pendant une synthèse en cours : deux charges
        # de front font tomber MPS (assertion Metal au milieu d'une génération).
        threading.Thread(target=charger_modele, args=(cible,), daemon=True).start()
    elif modele is None and not voix_prete and not verrou_chargement.locked():
        raise HTTPException(409, "aucun moteur n’est chargé — active un modèle dans l’onglet Modèles")
    job = uuid.uuid4().hex[:10]
    jobs[job] = {"etat": "attente", "debut": time.time()}
    threading.Thread(
        target=executer_generation,
        args=(job, texte, vitesse, (req.get("transcript") or "").strip(), reference),
        kwargs={"piper": piper, "phonon": phonon, "tonalite": tonalite},
        daemon=True,
    ).start()
    return {"job": job}


def _atempo(vitesse: float) -> list[str]:
    """atempo n'accepte que 0,5–2,0 : on chaîne les étages au besoin."""
    etages: list[str] = []
    reste = vitesse
    while reste > 2.0:
        etages.append("atempo=2.0")
        reste /= 2.0
    while reste < 0.5:
        etages.append("atempo=0.5")
        reste /= 0.5
    if abs(reste - 1.0) > 0.001:
        etages.append(f"atempo={reste:.6f}")
    return etages


def _filtres_audio(vitesse: float, tonalite: float, vitesse_wav: float, sample_rate: int) -> list[str]:
    """Chaîne ffmpeg : vitesse (atempo) puis tonalité (asetrate/aresample/atempo).

    La tonalité décale le pitch sans toucher à la durée : asetrate change le
    pitch et la vitesse ensemble, atempo compense la vitesse — pas besoin de
    rubberband (absent de certains ffmpeg). Piper gère la vitesse nativement
    (length_scale) : `vitesse_wav` vaut alors 1 pour ne pas doubler l'atempo."""
    filtres: list[str] = []
    if abs(vitesse_wav - 1.0) > 0.01:
        filtres.extend(_atempo(vitesse_wav))
    if abs(tonalite) > 0.01:
        facteur = 2 ** (tonalite / 12)
        filtres.append(f"asetrate={int(round(sample_rate * facteur))}")
        filtres.append(f"aresample={sample_rate}")
        filtres.extend(_atempo(1.0 / facteur))
    return filtres


def executer_generation(job, texte, vitesse, transcript, reference=None, piper=None, phonon=None, tonalite=0.0):
    try:
        # Normalisation française commune : « M. » → Monsieur, « Louis XVI » →
        # « Louis seize », « 1789 » → « mille sept cent… ». Le texte affiché
        # dans le studio reste la référence ; seule la synthèse reçoit la
        # forme développée. Phonon n'épelle pas les nombres : indispensable.
        texte = normalisation.normaliser(texte)
        debut = time.monotonic()
        with verrou_gen:
            vitesse_native = False
            attente = 0.0
            if piper:
                # Voix Piper co-résidente : aucune bascule de moteur, aucune
                # attente — le moteur de clonage reste chargé à côté.
                try:
                    import numpy as np
                    from piper import SynthesisConfig
                except ImportError as erreur:
                    raise RuntimeError("Piper n’est pas installé — onglet Modèles → Piper → Installer") from erreur
                jobs[job]["etat"] = "chargement"
                voix_piper = _voix_piper_chargee(piper["voix"])
                jobs[job]["etat"] = "generation"
                config = SynthesisConfig(length_scale=1.0 / vitesse,
                                         speaker_id=piper.get("locuteur"))
                morceaux = list(voix_piper.synthesize(texte, config))
                if not morceaux:
                    raise RuntimeError("Piper n’a rien synthétisé (phrase vide ?)")
                wav = np.concatenate([m.audio_int16_array for m in morceaux])
                sample_rate = morceaux[0].sample_rate
                vitesse_native = True          # vitesse déjà gérée par length_scale
            elif phonon:
                # Voix Phonon co-résidente, comme Piper : le moteur (~120 Mo)
                # vit à côté du moteur de clonage, aucune bascule ni attente.
                jobs[job]["etat"] = "generation"
                wav, sample_rate = _synthese_phonon(texte, phonon["voix"])
            else:
                jobs[job]["etat"] = "chargement"
                depart_attente = time.monotonic()
                _attendre_moteur(moteur_actif)
                attente = time.monotonic() - depart_attente
                jobs[job]["etat"] = "generation"
                reference = reference or dict(voix_courante)
                ref = str(reference["wav"])
                transcript = transcript or reference.get("transcript") or ""
                if moteur_pret == "dots":
                    resultat = modele.generate(
                        text=texte,
                        prompt_audio_path=ref,
                        prompt_text=(transcript or None),
                    )
                    wav = resultat["audio"].float().cpu().squeeze().numpy()
                    sample_rate = resultat["sample_rate"]
                elif moteur_pret == "qwen3":
                    wavs, sample_rate = modele.generate_voice_clone(
                        text=texte,
                        language="French",
                        ref_audio=ref,
                        ref_text=(transcript or ""),
                    )
                    wav = wavs[0]
                elif moteur_pret == "pocket":
                    etat = modele.get_state_for_audio_prompt(ref)
                    wav = modele.generate_audio(etat, texte).float().cpu().squeeze().numpy()
                    sample_rate = modele.sample_rate
                else:
                    # Cache de voix réutilisé : la référence n'est plus ré-encodée
                    # à chaque segment (build_prompt_cache coûtait ~7 s par appel).
                    reference = dict(reference, transcript=transcript)
                    tts = getattr(modele, "tts_model", None)
                    if hasattr(tts, "build_prompt_cache") and hasattr(tts, "_generate_with_prompt_cache"):
                        flux = tts._generate_with_prompt_cache(
                            target_text=texte, prompt_cache=_cache_voix(reference),
                            cfg_value=2.0, inference_timesteps=10, streaming=False)
                        try:
                            final_wav = next(flux)[0]
                        finally:
                            flux.close()
                        wav = final_wav.squeeze(0).cpu().numpy()
                        sample_rate = tts.sample_rate
                    else:                      # moteur sans cache de prompt : chemin historique
                        kwargs = dict(text=texte, reference_wav_path=ref,
                                      cfg_value=2.0, inference_timesteps=10)
                        if transcript:
                            kwargs.update(prompt_wav_path=ref, prompt_text=transcript)
                        wav = modele.generate(**kwargs)
                        sample_rate = modele.tts_model.sample_rate
            brute = SORTIES / f"{job}_brute.wav"
            fin_synthese = time.monotonic()
            sf.write(brute, wav, sample_rate, subtype="PCM_16")
            final = SORTIES / f"{job}.wav"
            filtres = _filtres_audio(vitesse, tonalite, 1.0 if vitesse_native else vitesse, sample_rate)
            if filtres:
                subprocess.run(
                    ["ffmpeg", "-y", "-loglevel", "error", "-i", str(brute),
                     "-filter:a", ",".join(filtres), str(final)],
                    check=True,
                )
                brute.unlink()
            else:
                brute.rename(final)
            final.with_suffix(".txt").write_text(texte, encoding="utf-8")
            jobs[job] = {"etat": "pret", "fichier": final.name, "duree": duree_audio(final), "debut": jobs[job]["debut"],
                         "mesures": {"attente": round(attente, 2),
                                     "synthese": round(fin_synthese - debut - attente, 2),
                                     "total": round(time.monotonic() - debut, 2)}}
    except Exception as e:  # noqa: BLE001 — remonte au client via /api/job
        jobs[job] = {"etat": "erreur", "erreur": str(e)[:500], "debut": jobs.get(job, {}).get("debut", time.time())}


TRANSCRIPTIONS = SORTIES / "transcriptions"


def _executer_transcription(job: str, wav: Path, nom: str):
    """Transcrit un audio utilisateur (page Voix → Texte), hors verrou moteur."""
    try:
        texte = transcrire(wav)   # l'ASR tourne dans son propre venv, CPU
        jobs[job] = {"etat": "pret", "texte": texte.strip(), "nom": nom,
                     "debut": jobs[job]["debut"]}
        wav.unlink(missing_ok=True)
    except Exception as e:  # noqa: BLE001 — remonte au client via /api/job
        jobs[job] = {"etat": "erreur", "erreur": str(e)[:400],
                     "debut": jobs.get(job, {}).get("debut", time.time())}


@app.post("/api/transcrire", status_code=202)
def lancer_transcription(audio: UploadFile = File(...)):
    """Voix → Texte : dépose un audio, récupère le texte (modèle ASR actif)."""
    brut = audio.file.read()
    if not brut:
        raise HTTPException(400, "fichier audio vide")
    if len(brut) > 200_000_000:
        raise HTTPException(413, "fichier trop volumineux (200 Mo maximum)")
    nom = audio.filename or "audio"
    TRANSCRIPTIONS.mkdir(parents=True, exist_ok=True)
    h = hashlib.md5(brut).hexdigest()[:12]
    src = TRANSCRIPTIONS / f"src_{h}{Path(nom).suffix or '.webm'}"
    src.write_bytes(brut)
    wav = TRANSCRIPTIONS / f"{h}_16k.wav"     # jamais le même chemin que l'entrée
    try:
        convertir_wav(src, wav)
    except (subprocess.CalledProcessError, FileNotFoundError) as exc:
        src.unlink(missing_ok=True)
        detail = (getattr(exc, "stderr", "") or str(exc))[:300]
        raise HTTPException(400, f"Conversion audio impossible : {detail or 'vérifie le fichier et ffmpeg'}") from exc
    finally:
        src.unlink(missing_ok=True)
    # état « transcription » distinct : les gardes du moteur TTS (une
    # génération à la fois) ne doivent pas bloquer une transcription.
    if any(j.get("type") == "transcription" and j.get("etat") == "transcription"
           for j in jobs.values()):
        raise HTTPException(409, "une transcription est déjà en cours")
    job = uuid.uuid4().hex[:10]
    jobs[job] = {"etat": "transcription", "debut": time.time(), "type": "transcription", "nom": nom}
    threading.Thread(target=_executer_transcription, args=(job, wav, nom), daemon=True).start()
    return {"job": job, "nom": nom}


@app.get("/api/job/{job_id}")
def etat_job(job_id: str):
    j = jobs.get(job_id)
    if not j:
        raise HTTPException(404, "job inconnu")
    out = dict(j)
    out["ecoule"] = round(time.time() - out.pop("debut", time.time()))
    return out


@app.get("/api/audio/{fichier}")
def audio(fichier: str):
    f = SORTIES / Path(fichier).name
    if not f.exists():
        raise HTTPException(404, "fichier introuvable")
    return FileResponse(f, media_type="audio/wav", filename=f.name)


# ------------------------------------------------------- lecture au fil de l'eau
# Le studio lit comme le téléphone : le texte est découpé en phrases, chaque
# phrase part dans son propre WAV dès qu'elle est prête, et la synthèse des
# suivantes continue pendant que la précédente s'écoute. Deux différences
# décisives avec « Générer » (qui rend un seul WAV pour tout le texte) :
#   • le cache de voix du clonage est construit UNE fois pour toute la lecture
#     (l'encodage de la référence coûtait plusieurs secondes à chaque appel) ;
#   • la synthèse est streamée : le premier son arrive avant la fin de la phrase.
# La lecture Piper est immédiate ; une voix clonée lit dès que sa premier phrase
# est prête, avec la qualité du moteur de clonage.

LECTURES: dict[str, dict] = {}          # id -> état de la lecture en cours
LECTURE_DOSSIER = SORTIES / "lectures"
LECTURES_GARDEES = 2                    # au-delà, la plus ancienne est arrêtée
verrou_lectures = threading.Lock()


def _cache_voix(reference: dict) -> dict:
    """Cache de voix du clonage, réutilisé d'un segment à l'autre.

    `build_prompt_cache` encode la référence (VAE audio + texte) : ~7 s à
    chaque appel, payés aujourd'hui pour chaque phrase générée. Le cache est
    lié au fichier de référence (mtime) et vidé quand le moteur change."""
    chemin = Path(reference["wav"])
    try:
        mtime = chemin.stat().st_mtime
    except OSError:
        mtime = 0.0
    cle = f"{reference.get('id','')}|{chemin}"
    entree = CACHES_VOIX.get(cle)
    if entree is not None and entree[0] == mtime and entree[1] == modele_epoch:
        return entree[2]
    transcript = (reference.get("transcript") or "").strip()
    cache = modele.tts_model.build_prompt_cache(
        prompt_text=transcript or None,
        prompt_wav_path=str(chemin) if transcript else None,
        reference_wav_path=str(chemin),
    )
    if len(CACHES_VOIX) >= 4:            # quelques voix suffisent, la mémoire reste bornée
        CACHES_VOIX.pop(next(iter(CACHES_VOIX)))
    CACHES_VOIX[cle] = (mtime, modele_epoch, cache)
    return cache


def _lecture_texte(texte: str) -> list[str]:
    """Phrases lisibles d'un texte libre, découpées comme dans les livres."""
    return livres.phrases_lisibles(livres._decouper_phrases(texte))


def _lecture_flux(flux: dict, defaut: dict | None = None) -> dict:
    """Valide la voix d'une phrase : Piper, Phonon, clone, vitesse et tonalité.

    `defaut` porte la voix du formulaire ; chaque segment d'un chapitre peut la
    remplacer (une voix par personnage, comme à la génération)."""
    flux = {**(defaut or {}), **(flux or {})}
    try:
        vitesse = float(flux.get("vitesse") or 1.0)
    except (TypeError, ValueError):
        raise HTTPException(400, "vitesse invalide")
    if not (VITESSE_MIN <= vitesse <= VITESSE_MAX):
        raise HTTPException(400, f"vitesse entre {VITESSE_MIN} et {VITESSE_MAX}")
    try:
        tonalite = float(flux.get("tonalite") or 0.0)
    except (TypeError, ValueError):
        raise HTTPException(400, "tonalité invalide")
    if not (TONALITE_MIN <= tonalite <= TONALITE_MAX):
        raise HTTPException(400, f"tonalité entre {TONALITE_MIN:g} et {TONALITE_MAX:g} demi-tons")
    piper = None
    piper_voix = str(flux.get("piper_voix") or "")
    if piper_voix:
        if not PIPER_ID_VALIDE.fullmatch(piper_voix) or piper_voix not in _piper_voix_installees():
            raise HTTPException(400, "voix Piper inconnue ou non téléchargée — choisis-en une dans le catalogue")
        locuteur = flux.get("piper_locuteur")
        if locuteur is not None:
            try:
                locuteur = int(locuteur)
            except (TypeError, ValueError):
                raise HTTPException(400, "locuteur invalide")
            if locuteur < 0:
                raise HTTPException(400, "locuteur invalide")
        piper = {"voix": piper_voix, "locuteur": locuteur}
    phonon = None
    phonon_voix = str(flux.get("phonon_voix") or "")
    if phonon_voix:
        if not PHONON_ID_VALIDE.fullmatch(phonon_voix) or phonon_voix not in _phonon_voix_installees():
            raise HTTPException(400, "voix Phonon inconnue ou non téléchargée — choisis-en une dans le catalogue")
        phonon = {"voix": phonon_voix}
    reference = None
    if piper is None and phonon is None:
         reference_id = str(flux.get("reference_id") or "")
         if reference_id:
             if not re.fullmatch(r"[a-f0-9]{12,64}", reference_id):
                 raise HTTPException(400, "identifiant de voix invalide")
             fichier_ref = VOIX / f"ref_{reference_id}.wav"
             if not fichier_ref.exists():
                 raise HTTPException(404, "voix de bibliothèque introuvable")
             infos = info_voix(reference_id, fichier_ref)
             reference = {"id": reference_id, "wav": fichier_ref, "transcript": infos["transcript"]}
         elif voix_courante:
             reference = {"id": voix_courante["id"], "wav": voix_courante["wav"],
                          "transcript": voix_courante.get("transcript", "")}
         else:
             raise HTTPException(400, "aucune voix définie : choisis ou enregistre un audio d'abord")
    return {"piper": piper, "phonon": phonon, "reference": reference, "vitesse": vitesse, "tonalite": tonalite}


@app.post("/api/lire")
def lancer_lecture(req: dict = Body(...)):
    """Démarre une lecture au fil de l'eau et renvoie ses phrases.

    Corps : `{texte, vitesse, tonalite, piper_voix, piper_locuteur}` pour un
    texte libre, ou `{segments: [{texte, piper_voix|reference_id, vitesse, tonalite}]}`
    pour un chapitre (une voix par personnage)."""
    texte = (req.get("texte") or "").strip()
    brut = req.get("segments")
    if isinstance(brut, list) and brut:
        if len(brut) > 3000:
            raise HTTPException(400, "chapitre trop long pour une lecture")
        defaut = {k: v for k, v in req.items() if k != "segments"}   # voix du formulaire
        # Le lecteur du studio envoie des segments déjà découpés phrase par
        # phrase : les respecter garde l'alignement segment ↔ phrase ↔ voix.
        respecter = bool(req.get("respecter_segments"))
        phrases = []
        for element in brut:
            if not isinstance(element, dict):
                raise HTTPException(400, "segment invalide")
            morceau = (element.get("texte") or "").strip()
            if not morceau:
                continue
            flux = _lecture_flux(element, defaut)
            textes = [morceau] if respecter else _lecture_texte(morceau)
            phrases.extend({"texte": p, "flux": flux} for p in textes)
    elif texte:
        if len(texte) > 200_000:
            raise HTTPException(400, "texte trop long pour une lecture")
        flux = _lecture_flux(req, None)
        phrases = [{"texte": p, "flux": flux} for p in _lecture_texte(texte)]
    else:
        raise HTTPException(400, "texte vide")
    if not phrases:
        raise HTTPException(400, "rien à lire")
    if moteur_eteint:
        raise HTTPException(409, "aucun moteur n’est chargé — active un modèle dans l’onglet Modèles")
    if verrou_gen.locked():
        raise HTTPException(409, "une génération est déjà en cours")
    moteur_cible = None
    if any(p["flux"]["piper"] is None and p["flux"]["phonon"] is None for p in phrases):
        if erreur_modele and modele is None:
            raise HTTPException(503, f"Le modèle n’a pas pu être chargé : {erreur_modele}")
        a_charger = _cible_implicite(False)
        moteur_cible = a_charger or moteur_pret
        if a_charger:
            threading.Thread(target=charger_modele, args=(a_charger,), daemon=True).start()
    lid = uuid.uuid4().hex[:10]
    moteur_lecture = ("piper" if all(p["flux"]["piper"] for p in phrases)
                      else "phonon" if all(p["flux"]["phonon"] for p in phrases)
                      else "clonage" if any(p["flux"]["reference"] for p in phrases)
                      else "piper+phonon")
    etat = {"id": lid, "etat": "attente", "total": len(phrases), "prets": 0, "index": 0,
            "erreur": "", "durees": [], "textes": [p["texte"] for p in phrases],
            "moteur": moteur_lecture,
            "debut": time.time(), "stop": threading.Event()}
    with verrou_lectures:
        LECTURES[lid] = etat
        for ancienne in list(LECTURES):
            if ancienne != lid and len(LECTURES) > LECTURES_GARDEES:
                LECTURES[ancienne]["stop"].set()
                LECTURES.pop(ancienne, None)
    threading.Thread(target=_executer_lecture, args=(lid, [p["flux"] for p in phrases], moteur_cible), daemon=True).start()
    return {"lecture": lid, "total": len(phrases), "phrases": etat["textes"], "moteur": etat["moteur"]}


def _executer_lecture(lid: str, flux: list[dict], moteur_cible: str | None) -> None:
    """Synthétise les phrases une à une, dans leur ordre d'écoute."""
    etat = LECTURES.get(lid)
    if etat is None:
        return
    dossier = LECTURE_DOSSIER / lid
    dossier.mkdir(parents=True, exist_ok=True)
    with verrou_gen:                        # un seul moteur chauffe à la fois (MPS)
        try:
            if moteur_cible:
                _attendre_moteur(moteur_cible)
            for index, reglage in enumerate(flux):
                if etat["stop"].is_set():
                    etat["etat"] = "arrete"
                    return
                etat["etat"] = "synthese"
                etat["index"] = index
                cible = dossier / f"{index:05d}.part.wav"
                final = dossier / f"{index:05d}.wav"
                debut = time.monotonic()
                _synthetiser_phrase(etat["textes"][index], reglage, cible)
                final.unlink(missing_ok=True)
                cible.rename(final)
                etat["durees"].append(round(duree_audio(final), 2))
                etat["prets"] = index + 1
                etat["secondes"] = round(time.monotonic() - debut, 2)
            etat["etat"] = "pret"
        except Exception as e:  # noqa: BLE001 — remonte au client via /api/lire/{id}
            etat["etat"] = "erreur"
            etat["erreur"] = str(e)[:500]


def _synthetiser_phrase(texte: str, reglage: dict, cible: Path) -> None:
    """Une phrase dans un WAV, avec la vitesse et la tonalité demandées."""
    texte = normalisation.normaliser(texte)
    import numpy as np

    if reglage["piper"]:
        from piper import SynthesisConfig

        voix = _voix_piper_chargee(reglage["piper"]["voix"])
        config = SynthesisConfig(length_scale=1.0 / reglage["vitesse"],
                                 speaker_id=reglage["piper"].get("locuteur"))
        morceaux = list(voix.synthesize(texte, config))
        if not morceaux:
            raise RuntimeError("Piper n’a rien synthétisé (phrase vide ?)")
        wav = np.concatenate([m.audio_int16_array for m in morceaux])
        sample_rate = morceaux[0].sample_rate
        sf.write(cible, wav, sample_rate, subtype="PCM_16")
        if abs(reglage["tonalite"]) > 0.01:          # tonalité : ffmpeg sur le WAV
            filtres = _filtres_audio(1.0, reglage["tonalite"], 1.0, sample_rate)
            apres = cible.with_suffix(".ft.wav")
            subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", str(cible),
                            "-filter:a", ",".join(filtres), str(apres)], check=True)
            apres.replace(cible)
        return
    if reglage["phonon"]:
        # Voix Phonon co-résidente : moteur ~120 Mo monté à côté, aucune bascule.
        wav, sample_rate = _synthese_phonon(texte, reglage["phonon"]["voix"])
        filtres = _filtres_audio(reglage["vitesse"], reglage["tonalite"], 1.0, sample_rate)
        if filtres:
            brute = cible.with_suffix(".brut.wav")
            sf.write(brute, wav, sample_rate, subtype="PCM_16")
            subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", str(brute),
                            "-filter:a", ",".join(filtres), str(cible)], check=True)
            brute.unlink(missing_ok=True)
        else:
            sf.write(cible, wav, sample_rate, subtype="PCM_16")
        return


    cache = _cache_voix(reglage["reference"])
    morceaux = []
    for wav, _, _ in modele.tts_model._generate_with_prompt_cache(
            target_text=texte, prompt_cache=cache, cfg_value=2.0,
            inference_timesteps=10, streaming=True, retry_badcase=False):
        morceaux.append(wav.squeeze(0).cpu().numpy())
    if not morceaux:
        raise RuntimeError("le moteur n’a rien synthétisé (phrase vide ?)")
    sample_rate = modele.tts_model.sample_rate
    audio = np.concatenate(morceaux)
    filtres = _filtres_audio(reglage["vitesse"], reglage["tonalite"], 1.0, sample_rate)
    if filtres:
        brute = cible.with_suffix(".brut.wav")
        sf.write(brute, audio, sample_rate, subtype="PCM_16")
        subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", str(brute),
                        "-filter:a", ",".join(filtres), str(cible)], check=True)
        brute.unlink(missing_ok=True)
    else:
        sf.write(cible, audio, sample_rate, subtype="PCM_16")


@app.get("/api/lire/{lid}")
def etat_lecture(lid: str):
    etat = LECTURES.get(lid)
    if etat is None:
        raise HTTPException(404, "lecture inconnue")
    return {k: v for k, v in etat.items() if k != "stop"} | {"ecoule": round(time.time() - etat["debut"])}


@app.get("/api/lire/{lid}/{index}")
def fichier_lecture(lid: str, index: int):
    etat = LECTURES.get(lid)
    if etat is None:
        raise HTTPException(404, "lecture inconnue")
    if index < 0 or index >= etat["total"]:
        raise HTTPException(404, "phrase inconnue")
    fichier = LECTURE_DOSSIER / lid / f"{index:05d}.wav"
    if not fichier.exists():
        raise HTTPException(404, "cette phrase n’est pas encore prête")
    return FileResponse(fichier, media_type="audio/wav")


@app.post("/api/lire/{lid}/arreter")
def arreter_lecture(lid: str):
    etat = LECTURES.get(lid)
    if etat is None:
        raise HTTPException(404, "lecture inconnue")
    etat["stop"].set()
    etat["etat"] = "arrete"
    return {"ok": True}


@app.post("/api/attribuer")
def attribuer_voix_telephone(req: dict = Body(...)):
    """Attribution des voix pour le lecteur Android (via la passerelle mobile).

    Reçoit les phrases du chapitre telles que le téléphone les a découpées et
    rend la distribution (personnages + genre de voix) puis un locuteur par
    phrase, dans l'ordre — l'analyse IA tourne ici, comme pour les livres."""
    titre = str(req.get("titre") or "Livre").strip()[:120]
    phrases = req.get("phrases")
    if not isinstance(phrases, list) or not 1 <= len(phrases) <= 400:
        raise HTTPException(400, "entre 1 et 400 phrases sont attendues")
    nettes: list[str] = []
    for phrase in phrases:
        if not isinstance(phrase, str) or not 1 <= len(phrase.strip()) <= 600:
            raise HTTPException(400, "phrase invalide (1 à 600 caractères)")
        nettes.append(phrase.strip())
    personnages = req.get("personnages", [])
    if not isinstance(personnages, list) or len(personnages) > 200 or any(
        not isinstance(p, dict) or
        any(not isinstance(p.get(k), str) or not 1 <= len(p[k]) <= 80 for k in ("id", "nom")) or
        p.get("genre") not in ("homme", "femme", "indetermine") or
        p.get("role") not in ("narrateur", "personnage") for p in personnages
    ):
        raise HTTPException(400, "distribution invalide (200 personnages maximum)")
    cfg = _lire_ia()
    if not (cfg.get("base_url") and cfg.get("cle") and cfg.get("modele")):
        raise HTTPException(400, "configuration IA absente : renseigne l'endpoint, la clé et le modèle dans Réglages IA")
    try:
        return livres.attribuer_telephone(cfg, titre, nettes, personnages)
    except ia.IaErreur as erreur:
        raise HTTPException(429 if ia.est_quota(erreur) else 400, ia.message_lisible(erreur))


# --------------------------------------------------------------- livres/audiobooks

def _id_livre(lid: str) -> str:
    """Valide l'identifiant (empreinte md5) avant toute manipulation de chemin."""
    if not re.fullmatch(r"[0-9a-f]{12}", lid):
        raise HTTPException(404, "livre inconnu")
    return lid


@app.post("/api/livres")
def creer_livre(epub: UploadFile = File(...)):
    brut = epub.file.read()
    if not brut:
        raise HTTPException(400, "fichier vide")
    try:
        return livres.importer_epub(epub.filename or "livre.epub", brut, LIVRES)
    except livres.LivreErreur as erreur:
        raise HTTPException(400, str(erreur))


@app.get("/api/livres")
def liste_livres():
    return {"livres": livres.lister(LIVRES)}


@app.get("/api/livres/{lid}")
def detail_livre(lid: str):
    livre = livres.lire(LIVRES, _id_livre(lid))
    if not livre:
        raise HTTPException(404, "livre inconnu")
    return livre


@app.get("/api/livres/{lid}/chapitre/{num}")
def chapitre_livre(lid: str, num: int):
    chapitre = livres.lire_chapitre(LIVRES, _id_livre(lid), num)
    if not chapitre:
        raise HTTPException(404, "chapitre inconnu")
    return chapitre


@app.put("/api/livres/{lid}/chapitre/{num}")
def modifier_chapitre(lid: str, num: int, req: dict = Body(...)):
    texte = (req.get("texte") or "").strip()
    if not texte:
        raise HTTPException(400, "texte vide")
    chapitre = livres.enregistrer_chapitre(
        LIVRES, _id_livre(lid), num, texte, titre=req.get("titre"))
    if not chapitre:
        raise HTTPException(404, "chapitre inconnu")
    return {**chapitre, "texte": texte}


@app.put("/api/livres/{lid}/chapitre/{num}/segment/{segment}/audio")
def sauvegarder_audio_segment(lid: str, num: int, segment: int, req: dict = Body(...)):
    fichier = Path(str(req.get("fichier") or "")).name
    empreinte = str(req.get("empreinte") or "")
    if not fichier.endswith(".wav") or not re.fullmatch(r"[a-f0-9]{8,16}", empreinte):
        raise HTTPException(400, "fichier ou empreinte de segment invalide")
    if not (SORTIES / fichier).is_file():
        raise HTTPException(404, "fichier audio introuvable")
    chapitre = livres.enregistrer_audio_segment(LIVRES, _id_livre(lid), num, segment, fichier, empreinte)
    if not chapitre:
        raise HTTPException(404, "segment inconnu")
    return {"ok": True, "audio_generes": len(chapitre.get("audio_segments", {}))}


@app.post("/api/livres/{lid}/chapitre/{num}/scinder")
def scinder_chapitre(lid: str, num: int, req: dict = Body(...)):
    try:
        position = int(req.get("position"))
    except (TypeError, ValueError):
        raise HTTPException(400, "position de coupure invalide")
    try:
        projet = livres.scinder_chapitre(
            LIVRES, _id_livre(lid), num, req.get("texte") or "", position,
            titre1=req.get("titre1"), titre2=req.get("titre2"))
    except livres.LivreErreur as erreur:
        raise HTTPException(400, str(erreur))
    if not projet:
        raise HTTPException(404, "chapitre inconnu")
    return projet


@app.post("/api/livres/{lid}/chapitre/{num}/reedecouper")
def redecouper_chapitre(lid: str, num: int):
    """Redécoupe le chapitre phrase par phrase (rythme de lecture), sans IA."""
    lid = _id_livre(lid)
    if any(j.get("etat") in ("attente", "chargement", "generation") for j in jobs.values()):
        raise HTTPException(409, "une génération est en cours : attends sa fin avant de redécouper")
    try:
        projet = livres.redecouper_chapitre(LIVRES, lid, num)
    except livres.LivreErreur as erreur:
        raise HTTPException(400, str(erreur))
    if not projet:
        raise HTTPException(404, "chapitre inconnu")
    return projet


@app.post("/api/livres/{lid}/renommer")
def renommer_livre(lid: str, req: dict = Body(...)):
    if not any(k in req for k in ("titre", "auteur")):
        raise HTTPException(400, "rien à renommer")
    try:
        projet = livres.renommer_livre(
            LIVRES, _id_livre(lid), titre=req.get("titre"), auteur=req.get("auteur"))
    except livres.LivreErreur as erreur:
        raise HTTPException(400, str(erreur))
    if not projet:
        raise HTTPException(404, "livre inconnu")
    return projet


@app.put("/api/livres/{lid}/voix")
def associer_voix_livre(lid: str, req: dict = Body(...)):
    correspondances = req.get("voix_assignees") or {}
    if not isinstance(correspondances, dict):
        raise HTTPException(400, "associations de voix invalides")
    ids_bibliotheque = {v["id"] for v in liste_voix()["voix"]}
    piper_installes = _piper_voix_installees()

    def voix_piper_valide(ref: str) -> bool:
        m = re.fullmatch(r"piper:([a-z]{2}_[A-Z]{2}-[A-Za-z0-9_]+-(?:x_low|low|medium|high))(?::(\d+))?", ref)
        return bool(m) and m.group(1) in piper_installes

    for voice in correspondances.values():
        if not voice:
            continue
        if voice.startswith("piper:"):
            if not voix_piper_valide(voice):
                raise HTTPException(400, "une voix Piper sélectionnée n'est plus téléchargée")
        elif voice not in ids_bibliotheque:
            raise HTTPException(400, "une voix sélectionnée n'existe plus dans la bibliothèque")
    reglages_bruts = req.get("reglages_voix") or {}
    if not isinstance(reglages_bruts, dict):
        raise HTTPException(400, "réglages par voix invalides")
    reglages = {}
    for role, reglage in reglages_bruts.items():
        if not isinstance(reglage, dict):
            raise HTTPException(400, "réglage par voix invalide")
        try:
            tonalite = float(reglage.get("tonalite") or 0.0)
            vitesse = float(reglage.get("vitesse") or 1.0)
        except (TypeError, ValueError):
            raise HTTPException(400, "réglage par voix invalide")
        if not (VITESSE_MIN <= vitesse <= VITESSE_MAX):
            raise HTTPException(400, f"vitesse entre {VITESSE_MIN} et {VITESSE_MAX}")
        if not (TONALITE_MIN <= tonalite <= TONALITE_MAX):
            raise HTTPException(400, f"tonalité entre {TONALITE_MIN:g} et {TONALITE_MAX:g} demi-tons")
        reglages[str(role)[:80]] = {"tonalite": tonalite, "vitesse": vitesse}
    projet = livres.enregistrer_correspondances_voix(LIVRES, _id_livre(lid), correspondances, reglages)
    if not projet:
        raise HTTPException(404, "livre inconnu")
    projet["auto_assigne"] = []      # un réglage manuel reprend la main sur l'automatisation
    livres._ecrire_projet(LIVRES, _id_livre(lid), projet)
    return {"voix_assignees": projet.get("voix_assignees", {}),
            "reglages_voix": projet.get("reglages_voix", {})}


@app.delete("/api/livres/{lid}")
def supprimer_livre(lid: str):
    lid = _id_livre(lid)
    if lid in analyses_en_cours:
        raise HTTPException(409, "une analyse est en cours : attends sa fin avant de supprimer")
    if not livres.supprimer(LIVRES, lid):
        raise HTTPException(404, "livre inconnu")
    return {"ok": True}


@app.get("/api/livres/{lid}/couverture")
def couverture_livre(lid: str):
    chemin = livres.chemin_couverture(LIVRES, _id_livre(lid))
    if not chemin:
        raise HTTPException(404, "aucune couverture")
    return FileResponse(chemin)


# ------------------------------------------------------------------ analyse IA

analyses_en_cours: set[str] = set()


def _lire_ia() -> dict:
    """Renvoie le profil IA actif, en lisant aussi l'ancien format simple."""
    try:
        donnees = json.loads(FICHIER_IA.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    profils = donnees.get("profils")
    if isinstance(profils, list):
        return next((p for p in profils if p.get("id") == donnees.get("actif")), {})
    return donnees


def _lire_profils_ia() -> dict:
    try:
        donnees = json.loads(FICHIER_IA.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {"profils": [], "actif": ""}
    if isinstance(donnees.get("profils"), list):
        return {"profils": donnees["profils"], "actif": donnees.get("actif", "")}
    if donnees.get("base_url") and donnees.get("modele"):
        ancien = {**donnees, "id": "profil-historique", "nom": donnees.get("modele", "Profil historique")}
        return {"profils": [ancien], "actif": ancien["id"]}
    return {"profils": [], "actif": ""}


def _ecrire_profils_ia(donnees: dict) -> None:
    FICHIER_IA.parent.mkdir(parents=True, exist_ok=True)
    FICHIER_IA.write_text(json.dumps(donnees, ensure_ascii=False, indent=2), encoding="utf-8")
    try:
        os.chmod(FICHIER_IA, 0o600)
    except OSError:
        pass


def _vue_profil_ia(profil: dict, actif: bool) -> dict:
    cle = profil.get("cle", "")
    hote = urlparse(profil.get("base_url", "")).hostname or ""
    local = hote in ("localhost", "127.0.0.1", "::1")
    return {"id": profil.get("id", ""), "nom": profil.get("nom", ""),
            "base_url": profil.get("base_url", ""), "modele": profil.get("modele", ""),
            "cle_masquee": f"…{cle[-4:]}" if len(cle) > 4 else ("clé locale" if not cle else "•••"),
            "configure": bool(profil.get("base_url") and profil.get("modele") and (cle or local)),
            "actif": actif}


@app.get("/api/ia/profils")
def lister_profils_ia():
    donnees = _lire_profils_ia()
    return {"profils": [_vue_profil_ia(p, p.get("id") == donnees["actif"]) for p in donnees["profils"]],
            "actif": donnees["actif"]}


@app.post("/api/ia/profils")
def ajouter_profil_ia(req: dict = Body(...)):
    try:
        cfg = ia.valider_config(req.get("base_url", ""), req.get("cle", ""), req.get("modele", ""))
    except ia.IaErreur as erreur:
        raise HTTPException(400, str(erreur))
    donnees = _lire_profils_ia()
    profil = {"id": uuid.uuid4().hex[:12], "nom": (req.get("nom") or req.get("modele") or "Nouveau provider").strip()[:80], **cfg}
    donnees["profils"].append(profil)
    if not donnees.get("actif"):
        donnees["actif"] = profil["id"]
    _ecrire_profils_ia(donnees)
    return _vue_profil_ia(profil, profil["id"] == donnees["actif"])


@app.put("/api/ia/profils/{pid}")
def modifier_profil_ia(pid: str, req: dict = Body(...)):
    donnees = _lire_profils_ia()
    profil = next((p for p in donnees["profils"] if p.get("id") == pid), None)
    if not profil:
        raise HTTPException(404, "profil IA inconnu")
    try:
        cle = "" if req.get("supprimer_cle") else (req.get("cle") or profil.get("cle", ""))
        cfg = ia.valider_config(req.get("base_url", profil.get("base_url", "")),
                                cle,
                                req.get("modele", profil.get("modele", "")))
    except ia.IaErreur as erreur:
        raise HTTPException(400, str(erreur))
    profil.update(cfg)
    profil["nom"] = (req.get("nom") or profil.get("nom") or cfg["modele"]).strip()[:80]
    _ecrire_profils_ia(donnees)
    return _vue_profil_ia(profil, profil["id"] == donnees["actif"])


@app.delete("/api/ia/profils/{pid}")
def supprimer_profil_ia(pid: str):
    donnees = _lire_profils_ia()
    restants = [p for p in donnees["profils"] if p.get("id") != pid]
    if len(restants) == len(donnees["profils"]):
        raise HTTPException(404, "profil IA inconnu")
    donnees["profils"] = restants
    if donnees.get("actif") == pid:
        donnees["actif"] = restants[0]["id"] if restants else ""
    _ecrire_profils_ia(donnees)
    return {"ok": True, "actif": donnees["actif"]}


@app.post("/api/ia/profils/{pid}/activer")
def activer_profil_ia(pid: str):
    donnees = _lire_profils_ia()
    if not any(p.get("id") == pid for p in donnees["profils"]):
        raise HTTPException(404, "profil IA inconnu")
    donnees["actif"] = pid
    _ecrire_profils_ia(donnees)
    return {"ok": True, "actif": pid}


@app.get("/api/ia/config")
def lire_config_ia():
    cfg = _lire_ia()
    cle = cfg.get("cle", "")
    return {
        "base_url": cfg.get("base_url", ""),
        "modele": cfg.get("modele", ""),
        "cle_masquee": f"…{cle[-4:]}" if len(cle) > 4 else ("•••" if cle else ""),
        "configuree": _vue_profil_ia(cfg, True)["configure"],
    }


@app.post("/api/ia/config")
def enregistrer_config_ia(req: dict = Body(...)):
    existante = _lire_ia()
    try:
        cfg = ia.valider_config(
            (req.get("base_url") or existante.get("base_url") or ""),
            (req.get("cle") or existante.get("cle") or ""),
            (req.get("modele") or existante.get("modele") or ""),
        )
    except ia.IaErreur as erreur:
        raise HTTPException(400, str(erreur))
    donnees = _lire_profils_ia()
    if donnees["actif"] and any(p.get("id") == donnees["actif"] for p in donnees["profils"]):
        profil = next(p for p in donnees["profils"] if p.get("id") == donnees["actif"])
        profil.update(cfg)
        profil["nom"] = req.get("nom") or profil.get("nom") or cfg["modele"]
    else:
        profil = {"id": uuid.uuid4().hex[:12], "nom": req.get("nom") or cfg["modele"], **cfg}
        donnees["profils"].append(profil)
        donnees["actif"] = profil["id"]
    _ecrire_profils_ia(donnees)
    return {"ok": True, "configuree": True}


@app.post("/api/ia/tester")
def tester_config_ia(req: dict = Body(default=None)):
    donnees = _lire_profils_ia()
    pid = (req or {}).get("profil_id") or donnees["actif"]
    cfg = next((p for p in donnees["profils"] if p.get("id") == pid), {})
    if not (cfg.get("base_url") and cfg.get("modele")):
        raise HTTPException(400, "configuration IA absente : ajoute un provider dans Réglages IA")
    try:
        reponse = ia.completer(cfg, [{"role": "user", "content": "Réponds exactement : ok"}], timeout=30)
    except ia.IaErreur as erreur:
        raise HTTPException(400, str(erreur))
    return {"ok": True, "reponse": reponse.strip()[:60]}


@app.post("/api/ia/profils/{pid}/tester")
def tester_profil_ia(pid: str):
    return tester_config_ia({"profil_id": pid})


# --------------------------------------------------------------- contrôle Laya (local)

@app.get("/api/laya/etat")
def etat_laya():
    """Disponibilité du modèle local de contrôle d'attribution."""
    return laya_local.etat()


@app.post("/api/laya/charger", status_code=202)
def charger_laya():
    """Charge le modèle multilingue en tâche de fond (téléchargé une fois)."""
    return laya_local.charger_en_fond()


@app.post("/api/livres/{lid}/chapitre/{num}/verifier")
def verifier_chapitre(lid: str, num: int):
    """Relit les attributions du chapitre avec Laya : signale les segments
    « narrateur » qui contiennent probablement du dialogue."""
    if not laya_local.pret():
        raise HTTPException(409, "Laya se charge — relance la vérification dans un instant")
    chapitre = livres.lire_chapitre(LIVRES, _id_livre(lid), num)
    if not chapitre:
        raise HTTPException(404, "chapitre inconnu")
    segments: list[tuple[str, str]] = []
    for ligne in chapitre["texte"].splitlines():
        trouve = livres.VOIX_LIGNE.match(ligne.strip())
        if trouve:
            segments.append((livres._slug(trouve.group(1) or trouve.group(2)), trouve.group(3).strip()))
    if not segments:
        raise HTTPException(400, "chapitre pas encore analysé : lance d'abord l'analyse IA")
    resultats = laya_local.verifier_segments(segments)
    suspects = sum(1 for r in resultats if r.get("dialogue"))
    return {"segments": resultats, "suspects": suspects, "total": len(segments)}


@app.get("/api/laya/etat")
def etat_laya():
    """Disponibilité du modèle local de contrôle d'attribution."""
    return laya_local.etat()


# --------------------------------------------------------------- export audiobook

PAUSE_VIRGULE, PAUSE_PARAGRAPHE, PAUSE_PHRASE = 0.22, 0.55, 0.5


def _pause_pour(phrase: str) -> float:
    """Pause insérée après un segment, selon sa ponctuation finale."""
    fin = phrase.rstrip()
    if fin.endswith((",", ";", ":")):
        return PAUSE_VIRGULE
    if fin.endswith((".", "!", "?", "…", "»", '"')):
        return PAUSE_PHRASE
    return PAUSE_PARAGRAPHE


def _segments_export(racine: Path, lid: str, num: int) -> list[tuple[Path, float]]:
    """WAV générés du chapitre, dans l'ordre du texte, avec leur pause ; 409 s'il en manque."""
    projet = livres.lire(racine, lid)
    if not projet:
        raise HTTPException(404, "livre inconnu")
    chapitre = next((c for c in projet["chapitres"] if c["num"] == num), None)
    if not chapitre:
        raise HTTPException(404, "chapitre inconnu")
    audio = chapitre.get("audio_segments", {})
    texte = livres.lire_chapitre(racine, lid, num)["texte"]
    segments: list[tuple[Path, float]] = []
    manquants: list[int] = []
    for index, ligne in enumerate(texte.splitlines(), 1):
        trouve = livres.VOIX_LIGNE.match(ligne.strip())
        if not trouve:
            continue
        info = audio.get(str(index))
        fichier = SORTIES / Path(info["fichier"]).name if info else None
        if not fichier or not fichier.exists():
            manquants.append(index)
            continue
        segments.append((fichier, _pause_pour(trouve.group(3))))
    if manquants:
        apercu = ", ".join(str(m) for m in manquants[:6])
        raise HTTPException(409, f"{len(manquants)} segment(s) sans audio (ex. {apercu}) — génère le chapitre d'abord")
    if not segments:
        raise HTTPException(400, "aucun segment généré pour ce chapitre")
    return segments


def _concatener_wav(elements: list[tuple[Path, float]], sortie: Path) -> None:
    """Normalise chaque WAV (24 kHz mono) puis concatène avec les silences."""
    tmp = sortie.parent / "_tmp"
    tmp.mkdir(parents=True, exist_ok=True)
    for ancien in tmp.glob("*"):
        ancien.unlink()
    lignes: list[str] = []
    for n, (chemin, pause) in enumerate(elements):
        part = tmp / f"part-{n:04d}.wav"
        subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", str(chemin),
                        "-ar", "24000", "-ac", "1", "-c:a", "pcm_s16le", str(part)], check=True)
        lignes.append(f"file '{part}'")
        if pause:
            sil = tmp / f"sil-{pause}.wav"
            if not sil.exists():
                subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "lavfi",
                                "-i", "anullsrc=r=24000:cl=mono", "-t", str(pause),
                                "-c:a", "pcm_s16le", str(sil)], check=True)
            lignes.append(f"file '{sil}'")
    liste = tmp / "liste.txt"
    liste.write_text("\n".join(lignes), encoding="utf-8")
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "concat", "-safe", "0",
                    "-i", str(liste), "-c", "copy", str(sortie)], check=True)
    for ancien in tmp.glob("*"):
        ancien.unlink()


def _exporter_chapitre_wav(racine: Path, lid: str, num: int) -> Path:
    segments = _segments_export(racine, lid, num)
    exports = racine / lid / "exports"
    exports.mkdir(parents=True, exist_ok=True)
    sortie = exports / f"chapitre-{num:03d}.wav"
    _concatener_wav(segments, sortie)
    return sortie


def _duree_audio(chemin: Path) -> float:
    out = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration",
                          "-of", "csv=p=0", str(chemin)], capture_output=True, text=True, check=True)
    return float(out.stdout.strip())


def _ecrire_m4b(parties: list[Path], chapitres: list[dict], projet: dict,
                final: Path, couverture: Path | None) -> None:
    """Assemble les chapitres en un M4B : marqueurs de chapitres + pochette."""
    tmp = final.parent / "_tmp"
    tmp.mkdir(parents=True, exist_ok=True)
    complet = tmp / "complet.wav"
    liste = tmp / "liste.txt"
    liste.write_text("\n".join(f"file '{p}'" for p in parties), encoding="utf-8")
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "concat", "-safe", "0",
                    "-i", str(liste), "-c", "copy", str(complet)], check=True)
    meta = [";FFMETADATA1", f"title={projet['titre']}",
            f"artist={projet.get('auteur') or 'PK Voice Studio'}"]
    for c in chapitres:
        meta += ["[CHAPTER]", "TIMEBASE=1/1000",
                 f"START={int(c['start'] * 1000)}", f"END={int((c['start'] + c['duree']) * 1000)}",
                 f"title={c['titre']}"]
    ffd = tmp / "chapitres.txt"
    ffd.write_text("\n".join(meta), encoding="utf-8")
    cmd = ["ffmpeg", "-y", "-loglevel", "error", "-i", str(complet), "-i", str(ffd)]
    if couverture:
        cmd += ["-i", str(couverture), "-map", "0:a", "-map", "2:v",
                "-disposition:v", "attached_pic", "-c:v", "mjpeg"]
    cmd += ["-map_metadata", "1", "-c:a", "aac", "-b:a", "96k", str(final)]
    subprocess.run(cmd, check=True)


exports_jobs: dict[str, dict] = {}


@app.post("/api/livres/{lid}/chapitre/{num}/exporter")
def exporter_chapitre(lid: str, num: int):
    """Concatène les segments générés du chapitre (pauses selon ponctuation)."""
    wav = _exporter_chapitre_wav(LIVRES, _id_livre(lid), num)
    return {"ok": True, "duree": round(_duree_audio(wav), 1)}


@app.get("/api/livres/{lid}/chapitre/{num}/fichier")
def fichier_chapitre(lid: str, num: int):
    f = LIVRES / _id_livre(lid) / "exports" / f"chapitre-{num:03d}.wav"
    if not f.exists():
        raise HTTPException(404, "export introuvable : exporte d'abord le chapitre")
    return FileResponse(f, media_type="audio/wav", filename=f.name)


@app.post("/api/livres/{lid}/exporter", status_code=202)
def exporter_livre(lid: str):
    """Assemble tous les chapitres générés en un M4B chapitré (tâche de fond)."""
    lid = _id_livre(lid)
    job = exports_jobs.get(lid)
    if job and job.get("etat") == "en_cours":
        raise HTTPException(409, "un export est déjà en cours pour ce livre")
    exports_jobs[lid] = {"etat": "en_cours", "chapitre": 0, "total": 0, "ignores": []}
    threading.Thread(target=_executer_export_livre, args=(lid,), daemon=True).start()
    return exports_jobs[lid]


@app.get("/api/livres/{lid}/export")
def etat_export_livre(lid: str):
    lid = _id_livre(lid)
    job = exports_jobs.get(lid)
    if not job:
        raise HTTPException(404, "aucun export lancé pour ce livre")
    return job


@app.get("/api/livres/{lid}/fichier")
def fichier_livre(lid: str):
    lid = _id_livre(lid)
    f = LIVRES / lid / "exports" / "livre.m4b"
    if not f.exists():
        raise HTTPException(404, "aucun export de livre : lance d'abord l'export")
    projet = livres.lire(LIVRES, lid)
    nom = re.sub(r"[^a-zA-Z0-9]+", "-", projet["titre"] if projet else "audiobook").strip("-") or "audiobook"
    return FileResponse(f, media_type="audio/mp4", filename=f"{nom}.m4b")


def _executer_export_livre(lid: str) -> None:
    job = exports_jobs[lid]
    try:
        projet = livres.lire(LIVRES, lid)
        if not projet:
            raise RuntimeError("livre inconnu")
        exports = LIVRES / lid / "exports"
        exports.mkdir(parents=True, exist_ok=True)
        couverture = LIVRES / lid / "couverture.jpg"
        parties: list[Path] = []
        meta: list[dict] = []
        ignores: list[dict] = []
        t = 0.0
        job["total"] = len(projet["chapitres"])
        for c in projet["chapitres"]:
            try:
                wav = _exporter_chapitre_wav(LIVRES, lid, c["num"])
            except HTTPException as e:
                ignores.append({"num": c["num"], "titre": c["titre"], "raison": e.detail})
                job["ignores"] = ignores
                continue
            duree = _duree_audio(wav)
            meta.append({"titre": c["titre"], "start": t, "duree": duree})
            t += duree
            parties.append(wav)
            job["chapitre"] = c["num"]
        if not parties:
            raise RuntimeError("aucun chapitre exportable : génère d'abord des segments")
        final = exports / "livre.m4b"
        _ecrire_m4b(parties, meta, projet, final, couverture if couverture.exists() else None)
        job.update(etat="pret", fichier=final.name, ignores=ignores)
    except Exception as e:  # noqa: BLE001 — remonte au client via /api/livres/{id}/export
        job.update(etat="erreur", erreur=str(e)[:300])


@app.post("/api/livres/{lid}/analyser", status_code=202)
def lancer_analyse(lid: str, req: dict = Body(default=None)):
    lid = _id_livre(lid)
    req = req or {}
    projet = livres.lire(LIVRES, lid)
    if not projet:
        raise HTTPException(404, "livre inconnu")
    cfg = _lire_ia()
    if not (cfg.get("base_url") and cfg.get("cle") and cfg.get("modele")):
        raise HTTPException(400, "configuration IA absente : renseigne l'endpoint, la clé et le modèle dans Réglages IA")
    if lid in analyses_en_cours or projet.get("analyse", {}).get("etat") == "en_cours":
        faites = sum(1 for c in projet["chapitres"] if c.get("analyse") == "faite")
        raise HTTPException(
            409, f"une analyse est déjà en cours pour ce livre ({faites}/{len(projet['chapitres'])} chapitres faits) — "
                 "suis la progression sur la carte du livre ; après un arrêt du studio, elle devient reprise automatiquement")
    numero = req.get("chapitre")
    numeros = [int(numero)] if numero else None
    if numeros and not any(c["num"] in numeros for c in projet["chapitres"]):
        raise HTTPException(404, "chapitre inconnu")
    forcer = bool(req.get("forcer"))

    def tache():
        analyses_en_cours.add(lid)
        try:
            livres.analyser_livre(LIVRES, lid, cfg, numeros=numeros, forcer=forcer)
        except Exception as erreur:  # noqa: BLE001 — l'état d'erreur doit rester visible dans le projet
            projet["analyse"] = {"etat": "erreur", "erreur": str(erreur)[:300]}
            livres._ecrire_projet(LIVRES, lid, projet)
        finally:
            analyses_en_cours.discard(lid)

    threading.Thread(target=tache, daemon=True).start()
    return {"ok": True, "etat": "en_cours"}


@app.post("/api/livres/{lid}/attribuer")
def attribuer_livre_local(lid: str):
    """Attribue les voix aux rôles SANS IA : genre d'abord, réutilisation ensuite.

    Étape 3 du parcours livre : gratuite et locale, elle ne consomme aucun
    token et fonctionne même sans clé IA."""
    lid = _id_livre(lid)
    projet = livres.lire(LIVRES, lid)
    if not projet:
        raise HTTPException(404, "livre inconnu")
    if not projet.get("cast"):
        raise HTTPException(409, "aucun rôle détecté : lance d'abord l'analyse (étape 2) "
                                 "ou attribue les voix à la main")
    rapport = _attribution_auto(projet)
    projet["analyse"] = {**(projet.get("analyse") or {}), "attribution_auto": rapport}
    livres._ecrire_projet(LIVRES, lid, projet)
    return {"ok": True, **rapport}


@app.post("/api/livres/{lid}/automatiser", status_code=202)
def automatiser_livre(lid: str, req: dict = Body(default=None)):
    """Tout automatiser : analyse IA si besoin → découpe phrase par phrase → voix.

    Avec {chapitre: n}, la séquence ne porte que sur ce chapitre ; sans lui,
    sur tout le livre. L'attribution des voix est automatique (genre des
    personnages d'abord) et ne remplace jamais une association manuelle."""
    lid = _id_livre(lid)
    req = req or {}
    projet = livres.lire(LIVRES, lid)
    if not projet:
        raise HTTPException(404, "livre inconnu")
    numero = req.get("chapitre")
    numeros = [int(numero)] if numero else None
    if numeros and not any(c["num"] in numeros for c in projet["chapitres"]):
        raise HTTPException(404, "chapitre inconnu")
    if lid in analyses_en_cours or projet.get("analyse", {}).get("etat") == "en_cours":
        raise HTTPException(409, "un traitement est déjà en cours pour ce livre — suis la progression sur la carte")
    besoin_analyse = any((numeros is None or c["num"] in numeros) and c.get("analyse") != "faite"
                         for c in projet["chapitres"])
    cfg = _lire_ia() if besoin_analyse else {}
    if besoin_analyse and not (cfg.get("base_url") and cfg.get("cle") and cfg.get("modele")):
        raise HTTPException(400, "configuration IA absente : renseigne l'endpoint, la clé et le modèle dans Réglages IA")
    # l'état passe en cours AVANT la réponse : l'interface suit la séquence
    # entière (analyse → phrases → voix) sans fenêtre où elle croirait avoir fini
    projet["analyse"] = {"etat": "en_cours", "phase": "préparation de l'automatisation",
                         "courant": 0, "total": 0}
    livres._ecrire_projet(LIVRES, lid, projet)

    def tache():
        analyses_en_cours.add(lid)
        try:
            if besoin_analyse:
                livres.analyser_livre(LIVRES, lid, cfg, numeros=numeros)
            etat = livres.lire(LIVRES, lid) or projet
            cibles = [c for c in etat["chapitres"]
                      if (numeros is None or c["num"] in numeros) and c.get("analyse") == "faite"]
            etat["analyse"] = {"etat": "en_cours", "phase": "découpage phrase par phrase",
                               "courant": 0, "total": len(cibles)}
            livres._ecrire_projet(LIVRES, lid, etat)
            for avance, chapitre in enumerate(cibles, 1):
                try:
                    livres.redecouper_chapitre(LIVRES, lid, chapitre["num"])
                except livres.LivreErreur:
                    pass    # chapitre vide ou jamais taggé : on passe
                etat = livres.lire(LIVRES, lid) or etat
                etat["analyse"] = {"etat": "en_cours", "phase": "découpage phrase par phrase",
                                   "courant": avance, "total": len(cibles)}
                livres._ecrire_projet(LIVRES, lid, etat)
            etat = livres.lire(LIVRES, lid) or etat
            etat["analyse"] = {"etat": "en_cours", "phase": "attribution automatique des voix",
                               "courant": 0, "total": 1}
            livres._ecrire_projet(LIVRES, lid, etat)
            rapport = _attribution_auto(etat)
            etat["analyse"] = {"etat": "faite",
                               "chapitres": sum(1 for c in etat["chapitres"] if c.get("analyse") == "faite"),
                               "attribution_auto": rapport}
            livres._ecrire_projet(LIVRES, lid, etat)
        except Exception as erreur:  # noqa: BLE001 — l'état d'erreur doit rester visible dans le projet
            etat = livres.lire(LIVRES, lid) or projet
            etat["analyse"] = {"etat": "erreur", "erreur": str(erreur)[:300]}
            livres._ecrire_projet(LIVRES, lid, etat)
        finally:
            analyses_en_cours.discard(lid)

    threading.Thread(target=tache, daemon=True).start()
    return {"ok": True, "etat": "en_cours"}


def lancer_serveur():
    global serveur_http
    interrompues = livres.reparer_analyses_interrompues(LIVRES)
    if interrompues:
        print(f">> {interrompues} analyse(s) marquée(s) interrompue(s) "
              "(arrêt du studio pendant l'analyse) : reprises possibles.", flush=True)
    PID_FILE.write_text(f"{os.getpid()}\n", encoding="utf-8")
    serveur_http = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=8809))
    try:
        serveur_http.run()
    finally:
        if PID_FILE.exists() and PID_FILE.read_text(encoding="utf-8").strip() == str(os.getpid()):
            PID_FILE.unlink()


if __name__ == "__main__":
    lancer_serveur()
