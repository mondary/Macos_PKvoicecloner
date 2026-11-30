/* PK Voice Studio v2 — bibliothèque de voix + éditeur texte → voix.
 * Tout tourne contre le serveur local FastAPI (voir src/server/serveur.py).
 */
(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);

  const ICON_PLAY = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5 3.1v9.8c0 .7.8 1.1 1.4.7l6.2-4.9c.5-.4.5-1.1 0-1.5L6.4 2.4C5.8 2 5 2.4 5 3.1Z"/></svg>';
  const ICON_PAUSE = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 3.2h2.4v9.6H4.5zM9.1 3.2h2.4v9.6H9.1z"/></svg>';
  const ICON_TRASH = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M2.5 4h11M6.5 4V2.8h3V4M4 4l.7 9h6.6L12 4M6.6 6.6v4M9.4 6.6v4"/></svg>';
  const ICON_MIC = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>';
  const ICON_DOWNLOAD = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" aria-hidden="true"><path d="M12 3v12m0-12 4 4m-4-4-4 4M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"/></svg>';
  const ICON_ARROW = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" aria-hidden="true"><path d="M5 12h14m0 0-6-6m6 6-6 6"/></svg>';
  const ICON_SPARK = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="m8 1 .9 2.2L11 4l-2.1.8L8 7l-.9-2.2L5 4l2.1-.8L8 1Zm5 7 .6 1.4L15 10l-1.4.6L13 12l-.6-1.4L11 10l1.4-.6L13 8ZM3 9l.6 1.4L5 11l-1.4.6L3 13l-.6-1.4L1 11l1.4-.6L3 9Z"/></svg>';
  const ICON_SPEAKER = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 10v4h3l4 4V6l-4 4H4z"/><path d="M15 9.5a4 4 0 0 1 0 5M17.6 7a7.5 7.5 0 0 1 0 10"/></svg>';
  const ICON_WAVE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M4 10v4M8 6v12M12 3v18M16 7v10M20 10v4"/></svg>';
  const ICON_TAG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M3 5.5A2.5 2.5 0 0 1 5.5 3H12l9 9-6.5 6.5-9-9V5.5Z"/><circle cx="8" cy="8" r="1.4"/></svg>';

  let speed = 1;
  let tonalite = 0;                 // demi-tons : -6…+6 (pitch-shift ffmpeg)
  let generating = false;
  let lectureLive = null;           // lecture au fil de l'eau en cours (voir plus bas)
  let voiceReady = false;
  let shuttingDown = false;
  let voices = [];
  let selectedId = null;
  // famille active de la bibliothèque : "clone" (Mes voix), "piper" ou "phonon"
  // (voix prêtes à l'emploi) — une seule voix active, toutes familles mêlées
  let familleVoix = "clone";

  // Voix Piper « prêtes à l'emploi » (catalogue téléchargeable, sans clonage)
  let piperVoices = [];
  let piperSelected = window.localStorage.getItem("pk-voice-studio-piper") || null;
  let piperNom = window.localStorage.getItem("pk-voice-studio-piper-nom") || "";
  let piperSpeaker = 0;
  // Voix Phonon « prêtes à l'emploi » (Gradium, catalogue téléchargeable)
  let phononVoices = [];
  let phononSelected = window.localStorage.getItem("pk-voice-studio-phonon") || null;
  let phononNom = window.localStorage.getItem("pk-voice-studio-phonon-nom") || "";
  let phononTelechargement = { actif: false, faits: 0, total: 0 };
  let catalogueTimer = null;
  let phononPollTimer = null;
  let catalogueEnCours = new Set();

  let recorder = null;
  let recordingStream = null;
  let recordingSeconds = 0;
  let recordingClock = null;
  let micAnalyser = null;
  let micRaf = null;
  let renaming = false;

  const previewAudio = new Audio();
  let previewId = null;
  let systemTimer = null;
  let toastTimer = null;

  const PANNEAU_AIDE = "Choisis une voix — clone ou Piper —, écris à droite, génère la prise";

  /* ---------------------- Navigation par sections ---------------------- */
  const VUES = {
    editor: "Texte → Voix",
    transcrire: "Voix → Texte",
    books: "Livres",
    voices: "Voix",
    models: "Moteurs",
    settings: "Réglages",
  };
  let vueActive = "editor";

  function appliquerVue(id, { pousserAncre = true } = {}) {
    // lien direct vers un livre (#livres/<id>) — utilisé par l'app macOS pour
    // ouvrir le studio des livres directement sur le livre demandé
    const livre = /^livres\/([A-Za-z0-9_-]+)$/.exec(id || "");
    if (livre) { pageLivre = livre[1]; id = "books"; }
    if (!VUES[id]) id = "editor";
    vueActive = id;
    document.body.classList.toggle("book-focus", id === "books" && Boolean(pageLivre));
    const panneau = document.querySelector(".demo-panel");
    panneau.hidden = !(id === "voices" || id === "editor");
    const stage = document.querySelector(".demo-stage");
    stage.classList.toggle("only-voices", id === "voices");
    stage.classList.toggle("only-editor", id === "editor");
    $("takes").hidden = id !== "editor";
    $("books").hidden = id !== "books";
    $("transcrire").hidden = id !== "transcrire";
    $("models").hidden = id !== "models";
    $("settings").hidden = id !== "settings";
    document.querySelectorAll(".dashboard-nav a").forEach((lien) => {
      const actif = lien.dataset.vue === id;
      lien.classList.toggle("active", actif);
      if (actif) lien.setAttribute("aria-current", "page");
      else lien.removeAttribute("aria-current");
    });
    document.querySelector(".breadcrumbs strong").textContent = VUES[id];
    if (id === "transcrire") chargerModelesTranscription();
    document.title = `PK Voice Studio — ${VUES[id]}`;
    if (pousserAncre) {
      history.replaceState(null, "", `#${id}`);
      window.scrollTo(0, 0);
    }
    if (livre) refreshBooks();     // la page du livre visé se rend dès la liste chargée
  }

  function bindNavEvents() {
    document.querySelectorAll("[data-vue]").forEach((lien) => {
      lien.addEventListener("click", (event) => {
        event.preventDefault();
        appliquerVue(lien.dataset.vue);
      });
    });
    // naviguer d'une ancre à l'autre ne recharge pas la page : suivre quand même
    window.addEventListener("hashchange", () => appliquerVue(location.hash.slice(1)));
    // raccourcis : ⌘1…⌘5 pour les destinations, ⌘, pour les réglages
    const raccourcis = { "1": "editor", "2": "transcrire", "3": "books", "4": "voices", "5": "models", ",": "settings" };
    window.addEventListener("keydown", (event) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
      const cible = raccourcis[event.key];
      if (!cible) return;
      event.preventDefault();
      appliquerVue(cible);
    });
  }

  /* ---------------------- Prises générées & tableau de bord ---------------------- */
  let audios = [];
  let takePlaying = null;

  async function refreshAudios() {
    try {
      const response = await fetch("/api/audios");
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.detail || "prise indisponible");
      audios = payload.audios || [];
    } catch (_) {
      return;
    }
    renderTakes();
  }

  function dureeTexte(secondes) {
    const s = Math.round(secondes || 0);
    if (s < 60) return `${s} s`;
    return `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, "0")}`;
  }

  function makeTakeRow(take) {
    const row = document.createElement("div");
    row.className = "take-row";
    const info = document.createElement("div");
    info.className = "take-info";
    const nom = document.createElement("div");
    nom.className = "take-name";
    nom.textContent = take.nom;
    const extrait = document.createElement("div");
    extrait.className = "take-excerpt";
    extrait.textContent = take.transcript ? take.transcript.slice(0, 110) : "Transcript non disponible";
    info.append(nom, extrait);
    const duree = document.createElement("span");
    duree.className = "take-duration";
    duree.textContent = dureeTexte(take.duree);
    const play = document.createElement("button");
    play.className = "icon-btn";
    play.type = "button";
    play.setAttribute("aria-label", `Écouter ${take.nom}`);
    play.innerHTML = ICON_PLAY;
    play.addEventListener("click", (event) => {
      event.stopPropagation();
      toggleTake(take.nom, play);
    });
    const download = document.createElement("a");
    download.className = "icon-btn";
    download.href = `/api/audio/${encodeURIComponent(take.nom)}`;
    download.download = take.nom;
    download.setAttribute("aria-label", `Télécharger ${take.nom}`);
    download.innerHTML = ICON_DOWNLOAD;
    row.append(info, duree, play, download);
    return row;
  }

  function toggleTake(nom, bouton) {
    if (takePlaying === nom && !previewAudio.paused) {
      previewAudio.pause();
      return;
    }
    if (!previewAudio.paused) previewAudio.pause();
    takePlaying = nom;
    previewAudio.src = `/api/audio/${encodeURIComponent(nom)}`;
    previewAudio.play().catch(() => notify("Lecture impossible", "error"));
  }

  function paintTakeButtons() {
    document.querySelectorAll(".take-row").forEach((row) => {
      const bouton = row.querySelector(".icon-btn");
      if (!bouton) return;
      const nom = row.querySelector(".take-name")?.textContent;
      bouton.innerHTML = nom === takePlaying && !previewAudio.paused ? ICON_PAUSE : ICON_PLAY;
    });
  }

  function renderTakes() {
    const list = $("prisesList");
    list.textContent = "";
    if (!audios.length) {
      const vide = document.createElement("div");
      vide.className = "take-empty";
      vide.textContent = "Aucune prise pour le moment — écris un texte à droite et clique Générer.";
      list.appendChild(vide);
      return;
    }
    audios.forEach((take) => list.appendChild(makeTakeRow(take)));
  }

  let modelesCatalogue = [];

  function modelesInstalles() {
    return modelesCatalogue.filter((m) => m.installe).length || null;
  }

  /* ---------------------- Toast & états ---------------------- */
  function notify(message, tone = "") {
    const toast = $("toast");
    toast.textContent = message;
    toast.className = `toast show ${tone}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toast.className = "toast"; }, 2600);
  }

  function setPresence(element, state) {
    element.className = `chip presence ${state}`;
  }

  function setVoiceStatus(message, tone = "") {
    $("etatVoix").textContent = message;
    $("etatVoix").className = `voice-status ${tone}`;
  }

  function setTakeStatus(message, tone = "") {
    $("etatGen").textContent = message;
    $("etatGen").className = `take-status ${tone}`;
  }

  function setPanelStatus(message, busy = false) {
    $("demoSub").textContent = message;
    $("demoSub").classList.toggle("busy", busy);
  }

  function setGenerating(state) {
    generating = state;
    $("generer").classList.toggle("busy", state);
    if (state) {
      $("genererLabel").textContent = "Rendu… 0 s";
      setPanelStatus("Rendu lancé…", true);
    } else {
      $("genererLabel").textContent = "Générer";
      setPanelStatus(PANNEAU_AIDE);
    }
    updateGenerateState();
  }

  /* ---------------------- Vitesse & estimation ---------------------- */
  function updatePace() {
    speed = Number($("vitesse").value);
    $("vitesse").style.setProperty("--pace-fill", `${((speed - 0.75) / 0.75) * 100}%`);
    $("vitesseVal").textContent = `${speed.toFixed(2)}×`;
    updateEstimate();
  }

  function updateTonalite() {
    tonalite = Number($("tonalite").value);
    $("tonaliteVal").textContent = tonalite === 0
      ? "0 demi-ton"
      : `${tonalite > 0 ? "+" : ""}${tonalite} demi-ton${Math.abs(tonalite) > 1 ? "s" : ""}`;
  }

  function updateEstimate() {
    const text = $("texte").value.trim();
    $("estimation").textContent = text ? `· ≈ ${Math.max(1, Math.round(text.length / 15 / speed))} s` : "";
  }

  function updateGenerateState() {
    const voixOk = familleVoix === "piper" ? Boolean(piperSelected)
      : familleVoix === "phonon" ? Boolean(phononSelected) : voiceReady;
    const pret = !shuttingDown && !generating && Boolean(voixOk) && Boolean($("texte").value.trim());
    $("generer").disabled = !pret || Boolean(lectureLive);
    $("lire").disabled = shuttingDown || generating || !voixOk
      || (!lectureLive && !$("texte").value.trim());
    $("lire").setAttribute("aria-pressed", String(Boolean(lectureLive)));
    $("lireLabel").textContent = lectureLive ? "Arrêter" : "Lire";
  }

  /* La voix active détermine le moteur de synthèse : Piper, Phonon ou clone. */
  function voixActiveOk() {
    return familleVoix === "piper" ? Boolean(piperSelected)
      : familleVoix === "phonon" ? Boolean(phononSelected) : voiceReady;
  }

  function corpsVoix(base) {
    if (familleVoix === "piper") {
      return { ...base, piper_voix: piperSelected, piper_locuteur: piperSpeaker };
    }
    if (familleVoix === "phonon") {
      return { ...base, phonon_voix: phononSelected };
    }
    return base;
  }

  /* ---------------------- Bibliothèque de voix ---------------------- */
  function prettyName(nom) {
    const base = (nom || "").replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim();
    return base || "voix sans nom";
  }

  function orbClass(id) {
    return `c${parseInt(id[0], 16) % 4}`;
  }

  async function refreshVoices(selectId = null) {
    try {
      const response = await fetch("/api/voix");
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.detail || "bibliothèque indisponible");
      voices = payload.voix || [];
    } catch (error) {
      setVoiceStatus(`Bibliothèque indisponible : ${error.message}`, "error");
      return;
    }
    await loadPiperVoix();
    await loadPhononVoix();

    // une voix demandée par un import/enregistrement devient la voix active
    if (selectId && voices.some((v) => v.id === selectId)) {
      await selectVoice(selectId, { silent: true });
      return;
    }

    const cloneValide = Boolean(selectedId) && voices.some((v) => v.id === selectedId);
    const piperValide = Boolean(piperSelected) && piperVoices.some((v) => v.id === piperSelected);
    const phononValide = Boolean(phononSelected) && phononVoices.some((v) => v.id === phononSelected);
    // une voix enregistrée mais absente de la bibliothèque (supprimée du cache,
    // ancienne version) : on le dit, au lieu de basculer en silence.
    const perdue = (selectedId && !cloneValide) || (piperSelected && !piperValide)
      || (phononSelected && !phononValide);
    const nomPerdu = (selectedId && !cloneValide)
      ? (voices.find((v) => v.id === selectedId)?.nom || selectedId)
      : (piperSelected && !piperValide) ? (piperNom || piperSelected)
        : (phononSelected && !phononValide) ? (phononNom || phononSelected) : "";
    if (!cloneValide) { selectedId = null; voiceReady = false; }
    if (!piperValide) { piperSelected = null; }
    if (!phononValide) { phononSelected = null; }

    const actifValide = familleVoix === "clone" ? cloneValide
      : familleVoix === "piper" ? piperValide : phononValide;
    if (!actifValide) {
      // la famille active suit ce qui existe encore ; à défaut, première voix disponible
      if (cloneValide) {
        familleVoix = "clone";
      } else if (piperValide) {
        familleVoix = "piper";
        selectPiperVoice(piperSelected, { silent: true });
      } else if (phononValide) {
        familleVoix = "phonon";
        selectPhononVoice(phononSelected, { silent: true });
      } else if (voices.length) {
        await selectVoice(voices[0].id, { silent: true });
      } else if (piperVoices.length) {
        familleVoix = "piper";
        selectPiperVoice(piperVoices[0].id, { silent: true });
      } else if (phononVoices.length) {
        familleVoix = "phonon";
        selectPhononVoice(phononVoices[0].id, { silent: true });
      } else {
        familleVoix = "clone";
        $("transcript").value = "";
        $("transcript").disabled = true;
        setVoiceStatus("Aucune voix : importe un clip, enregistre-toi, ou télécharge une voix dans les catalogues Piper ou Phonon.");
      }
    }
    renderVoices();
    majVoixEntetes();
    updateGenerateState();
    // dernier mot : une voix sélectionnée qui a disparu est signalée, même si
    // la bascule de famille vient de réécrire le statut.
    if (perdue) {
      setVoiceStatus(
        `« ${nomPerdu} » n’est plus dans la bibliothèque — la voix active a changé. Choisis une voix.`,
        "error");
    }
  }

  function majVoixEntetes() {
    const total = voices.length + piperVoices.length + phononVoices.length;
    $("voiceCount").textContent = total ? `${total} voix` : "0 voix";
    const parties = [];
    if (voices.length) parties.push(`${voices.length} clone${voices.length > 1 ? "s" : ""}`);
    if (piperVoices.length) parties.push(`${piperVoices.length} Piper`);
    if (phononVoices.length) parties.push(`${phononVoices.length} Phonon`);
    $("voiceFooterCount").textContent = parties.join(" · ");
  }

  /* ---------------- Voix Piper (catalogue, sans clonage) ---------------- */

  async function loadPiperVoix() {
    try {
      const response = await fetch("/api/piper/voix");
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.detail || "catalogue indisponible");
      piperVoices = payload.voix || [];
    } catch (_) {
      piperVoices = [];
    }
  }

  async function loadPhononVoix() {
    try {
      const response = await fetch("/api/phonon/voix");
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.detail || "catalogue indisponible");
      const avant = phononVoices.length;
      phononVoices = payload.voix || [];
      phononTelechargement = payload.telechargement || { actif: false, faits: 0, total: 0 };
      // les 15 voix arrivent par lots : on suit tant que le serveur travaille
      if (phononTelechargement.actif) {
        if (!phononPollTimer) {
          phononPollTimer = window.setInterval(() => refreshVoices(), 1500);
        }
      } else if (phononPollTimer) {
        window.clearInterval(phononPollTimer);
        phononPollTimer = null;
        if (phononVoices.length > avant) {
          notify(`${phononVoices.length} voix Phonon disponibles.`);
        }
      }
    } catch (_) {
      phononVoices = [];
    }
  }

  /* ---------- Écoute d'aperçu des voix Piper (un seul lecteur à la fois) ---------- */
  let apercuAudio = null;
  let apercuBouton = null;

  function stopperApercu() {
    if (apercuAudio) { apercuAudio.pause(); apercuAudio = null; }
    if (apercuBouton) {
      apercuBouton.innerHTML = ICON_PLAY;
      apercuBouton.classList.remove("playing", "loading");
      apercuBouton.disabled = false;
      apercuBouton = null;
    }
  }

  function togglePiperApercu(voice, locuteur, bouton, source = "piper") {
    if (apercuBouton === bouton && apercuAudio) { stopperApercu(); return; }
    stopperApercu();
    const base = source === "phonon" ? "/api/phonon/apercu/" : "/api/piper/apercu/";
    const suffix = source === "phonon" ? "" : `?locuteur=${locuteur || 0}`;
    const audio = new Audio(`${base}${encodeURIComponent(voice.id)}${suffix}`);
    apercuAudio = audio;
    apercuBouton = bouton;
    bouton.classList.add("loading");
    bouton.disabled = true;
    const arreter = () => { if (apercuBouton === bouton) stopperApercu(); };
    audio.addEventListener("playing", () => {
      if (apercuBouton !== bouton) return;
      bouton.classList.remove("loading");
      bouton.classList.add("playing");
      bouton.disabled = false;
      bouton.innerHTML = ICON_PAUSE;
    }, { once: true });
    audio.addEventListener("ended", arreter);
    audio.addEventListener("error", () => {
      arreter();
      notify("Aperçu indisponible pour cette voix.", "error");
    });
    audio.play().catch(() => {
      arreter();
      notify("Lecture impossible dans ce navigateur.", "error");
    });
  }

  function boutonApercu(voice, locuteur = 0, source = "piper") {
    const play = document.createElement("button");
    play.className = "play";
    play.type = "button";
    play.title = `Écouter un aperçu de « ${prettyName(voice.nom)} »`;
    play.setAttribute("aria-label", play.title);
    play.innerHTML = ICON_PLAY;
    play.addEventListener("click", (event) => {
      event.stopPropagation();
      togglePiperApercu(voice, locuteur, play, source);
    });
    return play;
  }

  function piperRow(voice, { locuteur = 0, nomLocuteur = "" } = {}) {
    const row = document.createElement("div");
    const choisi = voice.id === piperSelected && familleVoix === "piper" && locuteur === piperSpeaker;
    row.className = `piper-row${choisi ? " selected" : ""}`;
    row.tabIndex = 0;
    row.dataset.pvid = voice.id;
    row.dataset.plocuteur = String(locuteur);
    row.setAttribute("role", "button");
    const designation = `${prettyName(voice.nom)} · ${nomLocuteur || voice.qualite}`;
    row.setAttribute("aria-label", `Voix ${designation}, ${voice.langue}`);
    row.innerHTML =
      `<span class="check" aria-hidden="true">✓</span>` +
      `<span class="vname">${designation.replace(/</g, "&lt;")}</span>` +
      `<span class="piper-meta">` +
      `<span class="piper-lang">${voice.langue}</span>` +
      `<span class="piper-badge">${voice.taille_mo} Mo</span></span>`;

    const play = boutonApercu(voice, locuteur);
    row.appendChild(play);
    const del = document.createElement("button");
    del.className = "vdel";
    del.type = "button";
    del.setAttribute("aria-label", `Supprimer la voix ${voice.nom} du cache`);
    del.innerHTML = ICON_TRASH;
    del.addEventListener("click", (event) => { event.stopPropagation(); deletePiperVoice(voice); });
    row.appendChild(del);
    const activate = () => selectPiperVoice(voice.id, { locuteur });
    row.addEventListener("click", activate);
    row.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") { event.preventDefault(); activate(); }
    });
    return row;
  }

  function selectPiperVoice(id, { silent = false, locuteur = null } = {}) {
    const voice = piperVoices.find((v) => v.id === id);
    if (!voice) return;
    piperSelected = id;
    familleVoix = "piper";
    if (locuteur !== null) piperSpeaker = locuteur;
    else if (voice.locuteurs > 1) {
      const defaut = Object.values(voice.locuteur_noms || {})[0];
      piperSpeaker = defaut ?? 0;
    } else {
      piperSpeaker = 0;
    }
    window.localStorage.setItem("pk-voice-studio-piper", id);
    piperNom = voice.nom || "";
    window.localStorage.setItem("pk-voice-studio-piper-nom", piperNom);
    document.querySelectorAll(".piper-row").forEach((r) => {
      r.classList.toggle("selected",
        r.dataset.pvid === id && Number(r.dataset.plocuteur) === piperSpeaker);
    });
    document.querySelectorAll(".voice-row").forEach((r) => r.classList.remove("selected"));
    updateGenerateState();
    if (!silent) setVoiceStatus(`Voix ${voice.nom} prête — écris ton texte.`);
  }

  async function deletePiperVoice(voice) {
    if (!window.confirm(`Supprimer la voix ${voice.nom} (${voice.taille_mo} Mo) du cache ?`)) return;
    try {
      const response = await fetch(`/api/piper/voix/${encodeURIComponent(voice.id)}`, { method: "DELETE" });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.detail || "suppression impossible");
      notify(`Voix ${voice.nom} supprimée du cache.`);
      await refreshVoices();   // la sélection invalide est détectée et signalée
    } catch (error) {
      notify(`Suppression impossible : ${error.message}`, "error");
    }
  }

  /* ---------------- Voix Phonon (catalogue, sans clonage) ---------------- */

  function phononRow(voice) {
    const row = document.createElement("div");
    const choisi = voice.id === phononSelected && familleVoix === "phonon";
    row.className = `piper-row${choisi ? " selected" : ""}`;
    row.tabIndex = 0;
    row.dataset.pvid = voice.id;
    row.dataset.plocuteur = "0";
    row.setAttribute("role", "button");
    const designation = `${prettyName(voice.nom)} · ${voice.genre}${voice.age ? ` · ${voice.age}` : ""}`;
    row.setAttribute("aria-label", `Voix ${designation}, ${voice.langue}`);
    row.innerHTML =
      `<span class="check" aria-hidden="true">✓</span>` +
      `<span class="vname">${designation.replace(/</g, "&lt;")}</span>` +
      `<span class="piper-meta">` +
      `<span class="piper-lang">${voice.langue}</span>` +
      `<span class="piper-badge">${voice.taille_mo} Mo</span></span>`;

    const play = boutonApercu(voice, 0, "phonon");
    row.appendChild(play);
    const del = document.createElement("button");
    del.className = "vdel";
    del.type = "button";
    del.setAttribute("aria-label", `Supprimer la voix ${voice.nom} du cache`);
    del.innerHTML = ICON_TRASH;
    del.addEventListener("click", (event) => { event.stopPropagation(); deletePhononVoice(voice); });
    row.appendChild(del);
    const activate = () => selectPhononVoice(voice.id);
    row.addEventListener("click", activate);
    row.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") { event.preventDefault(); activate(); }
    });
    return row;
  }

  function selectPhononVoice(id, { silent = false } = {}) {
    const voice = phononVoices.find((v) => v.id === id);
    if (!voice) return;
    phononSelected = id;
    familleVoix = "phonon";
    window.localStorage.setItem("pk-voice-studio-phonon", id);
    phononNom = voice.nom || "";
    window.localStorage.setItem("pk-voice-studio-phonon-nom", phononNom);
    document.querySelectorAll(".piper-row").forEach((r) => {
      r.classList.toggle("selected",
        r.dataset.pvid === id && familleVoix === "phonon");
    });
    document.querySelectorAll(".voice-row").forEach((r) => r.classList.remove("selected"));
    updateGenerateState();
    if (!silent) setVoiceStatus(`Voix ${voice.nom} prête — écris ton texte.`);
  }

  async function deletePhononVoice(voice) {
    if (!window.confirm(`Supprimer la voix ${voice.nom} (${voice.taille_mo} Mo) du cache ?`)) return;
    try {
      const response = await fetch(`/api/phonon/voix/${encodeURIComponent(voice.id)}`, { method: "DELETE" });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.detail || "suppression impossible");
      notify(`Voix ${voice.nom} supprimée du cache.`);
      await refreshVoices();   // la sélection invalide est détectée et signalée
    } catch (error) {
      notify(`Suppression impossible : ${error.message}`, "error");
    }
  }

  /* ---------------- Catalogue des voix Piper & Phonon ---------------- */

  function fermerCatalogue() {
    clearInterval(catalogueTimer);
    catalogueTimer = null;
    stopperApercu();
    $("catalogOverlay").hidden = true;
    $("catalogOverlay").textContent = "";
    refreshVoices();               // les voix téléchargées rejoignent la section Piper
    libraryVoices = null;          // les options livres incluent les voix Piper
  }

  /* Depuis Modèles : ouvre la bibliothèque de voix sur la section Piper. */
  function voirVoixPiper() {
    appliquerVue("voices");
    window.setTimeout(() => {
      const section = document.querySelector('.voice-section[data-famille="piper"]');
      if (!section) return;
      section.scrollIntoView({ behavior: "smooth", block: "center" });
      section.classList.add("flash");
      window.setTimeout(() => section.classList.remove("flash"), 1900);
    }, 80);
  }

  /* Depuis Modèles : ouvre la bibliothèque de voix sur la section Phonon. */
  function voirVoixPhonon() {
    appliquerVue("voices");
    window.setTimeout(() => {
      const section = document.querySelector('.voice-section[data-famille="phonon"]');
      if (!section) return;
      section.scrollIntoView({ behavior: "smooth", block: "center" });
      section.classList.add("flash");
      window.setTimeout(() => section.classList.remove("flash"), 1900);
    }, 80);
  }

  /* Configuration des catalogues de voix « prêtes à l'emploi » (Piper, Phonon). */
  const CATALOGUES = {
    piper: {
      titre: "Catalogue de voix Piper",
      sous: "Voix prêtes à l'emploi, 100 % hors-ligne — un fichier de 20 à 80 Mo par voix.",
      recherche: "Rechercher (siwis, upmc, français…)",
      catalogue: (params) => `/api/piper/catalogue?${params}`,
      api: (id) => `/api/piper/voix/${encodeURIComponent(id)}`,
    },
    phonon: {
      titre: "Catalogue de voix Phonon",
      sous: "Voix françaises Gradium, 100 % hors-ligne — 0,3 Mo par voix (modèle Phonon FR ~120 Mo).",
      recherche: "Rechercher (Marius, Solène, femme…)",
      catalogue: (params) => `/api/phonon/catalogue?${params}`,
      api: (id) => `/api/phonon/voix/${encodeURIComponent(id)}`,
    },
  };

  async function ouvrirCatalogue(source = "piper") {
    const cfg = CATALOGUES[source] || CATALOGUES.piper;
    const overlay = $("catalogOverlay");
    overlay.textContent = "";
    const panneau = document.createElement("div");
    panneau.className = "catalog-panel";

    const head = document.createElement("div");
    head.className = "catalog-head";
    const titre = document.createElement("div");
    titre.innerHTML = `<strong>${cfg.titre}</strong>` +
      `<span>${cfg.sous}</span>`;
    const close = document.createElement("button");
    close.className = "catalog-close";
    close.type = "button";
    close.setAttribute("aria-label", "Fermer le catalogue");
    close.textContent = "×";
    close.addEventListener("click", fermerCatalogue);
    head.append(titre, close);

    const filtres = document.createElement("div");
    filtres.className = "catalog-filters";
    const recherche = document.createElement("input");
    recherche.type = "search";
    recherche.placeholder = cfg.recherche;
    const langue = document.createElement("select");
    langue.setAttribute("aria-label", "Filtrer par langue");
    filtres.append(recherche, langue);

    const liste = document.createElement("div");
    liste.className = "catalog-list";
    const pied = document.createElement("div");
    pied.className = "catalog-foot";
    panneau.append(head, filtres, liste, pied);
    overlay.appendChild(panneau);
    overlay.hidden = false;
    overlay.addEventListener("click", (event) => {
      if (event.target === overlay) fermerCatalogue();
    });
    document.addEventListener("keydown", function echap(event) {
      if (event.key === "Escape" && !overlay.hidden) { fermerCatalogue(); document.removeEventListener("keydown", echap); }
    });
    recherche.focus();

    let catalogue = { voix: [] };
    let langues = new Map();

    async function rafraichir() {
      const params = new URLSearchParams();
      if (recherche.value.trim()) params.set("q", recherche.value.trim());
      if (langue.value && langue.value !== "*") params.set("langue", langue.value);
      try {
        const response = await fetch(cfg.catalogue(params));
        catalogue = await response.json();
        if (!response.ok) throw new Error(catalogue.detail || "catalogue indisponible");
      } catch (error) {
        liste.textContent = "";
        pied.textContent = `Catalogue indisponible : ${error.message}`;
        return;
      }
      // le filtre langue se construit à partir du premier chargement complet
      if (!langues.size && !params.toString()) {
        const compteur = new Map();
        catalogue.voix.forEach((v) => {
          const nom = v.langue_nom || v.langue;
          const entree = compteur.get(nom) || { n: 0, code: v.langue };
          entree.n += 1;
          compteur.set(nom, entree);
        });
        langues.set("*", "Toutes les langues");
        langue.append(...[...compteur.entries()].sort((a, b) => b[1].n - a[1].n).map(([nom, entree]) => {
          const option = document.createElement("option");
          option.value = nom === "Français" ? "fr" : entree.code;
          option.textContent = `${nom} (${entree.n})`;
          return option;
        }));
        langue.insertBefore(new Option("Toutes les langues", "*"), langue.firstChild);
        langue.value = "*";
      }
      liste.textContent = "";
      catalogue.voix.forEach((voice) => liste.appendChild(catalogueRow(voice)));
      const enCours = catalogue.voix.filter((v) => catalogueEnCours.has(v.id)).length;
      pied.textContent = `${catalogue.total} voix · ${catalogue.installees} téléchargée${catalogue.installees > 1 ? "s" : ""}` +
        (enCours ? ` · ${enCours} téléchargement${enCours > 1 ? "s" : ""} en cours…` : "");
      if (catalogueEnCours.size) {
        clearInterval(catalogueTimer);
        catalogueTimer = setInterval(rafraichir, 2500);
      } else if (catalogueTimer && !params.toString()) {
        clearInterval(catalogueTimer);
        catalogueTimer = null;
      }
    }

    function catalogueRow(voice) {
      const row = document.createElement("div");
      row.className = "catalog-row";
      const info = document.createElement("div");
      info.className = "cat-info";
      const nom = document.createElement("span");
      nom.className = "cat-nom";
      nom.textContent = `${prettyName(voice.nom)}${voice.locuteurs > 1 ? ` (${voice.locuteurs} voix)` : ""}`;
      if (source === "phonon" && voice.description) nom.title = voice.description;
      const meta = document.createElement("div");
      meta.className = "cat-meta";
      const qualite = source === "phonon"
        ? `${voice.genre}${voice.age ? ` · ${voice.age}` : ""}`
        : voice.qualite;
      meta.innerHTML = `<span class="cat-lang">${voice.langue} · ${voice.langue_nom || ""}</span>` +
        `<span class="cat-qualite">${qualite}</span>` +
        `<span class="cat-taille">${voice.taille_mo} Mo</span>`;
      info.append(nom, meta);
      const bouton = document.createElement("button");
      bouton.className = "cat-btn";
      bouton.type = "button";
      if (catalogueEnCours.has(voice.id)) {
        bouton.className = "cat-btn";
        bouton.disabled = true;
        bouton.textContent = "Téléchargement…";
      } else if (voice.telechargee) {
        bouton.className = "cat-btn retirer";
        bouton.textContent = "Retirer";
        bouton.addEventListener("click", async () => {
          bouton.disabled = true;
          try {
            const response = await fetch(cfg.api(voice.id), { method: "DELETE" });
            const payload = await response.json();
            if (!response.ok) throw new Error(payload.detail || "suppression impossible");
            catalogueEnCours.delete(voice.id);
            notify(`Voix ${voice.nom} retirée du cache.`);
          } catch (error) {
            notify(`Suppression impossible : ${error.message}`, "error");
            bouton.disabled = false;
          }
          await rafraichir();
        });
      } else {
        bouton.textContent = `Télécharger · ${voice.taille_mo} Mo`;
        bouton.addEventListener("click", async () => {
          bouton.disabled = true;
          catalogueEnCours.add(voice.id);
          try {
            const response = await fetch(`${cfg.api(voice.id)}/installer`, { method: "POST" });
            const payload = await response.json();
            if (!response.ok) throw new Error(payload.detail || "installation impossible");
            if (payload.installe) catalogueEnCours.delete(voice.id);
          } catch (error) {
            catalogueEnCours.delete(voice.id);
            notify(`Téléchargement impossible : ${error.message}`, "error");
          }
          await rafraichir();
        });
      }
      row.append(info);
      if (voice.telechargee) row.append(boutonApercu(voice, 0, source));
      else {
        const play = document.createElement("button");
        play.className = "play";
        play.type = "button";
        play.disabled = true;
        play.title = "Télécharge la voix pour l'écouter";
        play.setAttribute("aria-label", play.title);
        play.innerHTML = ICON_PLAY;
        row.append(play);
      }
      row.append(bouton);
      return row;
    }

    recherche.addEventListener("input", rafraichir);
    langue.addEventListener("change", rafraichir);
    await rafraichir();
  }

  /* La bibliothèque montre toujours les deux familles, en sections : les
     clones de l'utilisateur puis les voix Piper prêtes à l'emploi. */
  function renderVoices() {
    const list = $("voiceList");
    list.textContent = "";

    const sectionClones = document.createElement("div");
    sectionClones.className = "voice-section";
    sectionClones.dataset.famille = "clones";
    sectionClones.appendChild(enteteSectionVoix(
      "Mes voix", String(voices.length), "Tes clones : clips importés et enregistrements"));
    if (voices.length) {
      voices.forEach((voice) => sectionClones.appendChild(voiceRow(voice)));
    } else {
      const vide = document.createElement("div");
      vide.className = "voice-section-vide";
      vide.textContent = "Aucune voix clonée pour l'instant — importe un clip ou enregistre-toi ci-dessous.";
      sectionClones.appendChild(vide);
    }
    list.appendChild(sectionClones);

    const sectionPiper = document.createElement("div");
    sectionPiper.className = "voice-section";
    sectionPiper.dataset.famille = "piper";
    const entete = enteteSectionVoix(
      "Voix Piper", String(piperVoices.length), "Voix prêtes à l'emploi, hors-ligne, sans clonage");
    const catalogue = document.createElement("button");
    catalogue.className = "voice-section-add";
    catalogue.type = "button";
    catalogue.textContent = "Catalogue";
    catalogue.title = "Télécharger ou retirer des voix Piper (20–80 Mo la voix)";
    catalogue.addEventListener("click", ouvrirCatalogue);
    entete.appendChild(catalogue);
    sectionPiper.appendChild(entete);
    if (piperVoices.length) {
      piperVoices.forEach((voice) => {
        // une voix multi-locuteurs déploie une ligne PAR locuteur
        const noms = Object.entries(voice.locuteur_noms || {});
        if (noms.length) {
          noms.forEach(([nom, id]) => sectionPiper.appendChild(
            piperRow(voice, { locuteur: Number(id), nomLocuteur: nom })));
        } else {
          sectionPiper.appendChild(piperRow(voice));
        }
      });
    } else {
      const vide = document.createElement("div");
      vide.className = "voice-section-vide";
      vide.textContent = "Aucune voix Piper téléchargée.";
      const lien = document.createElement("button");
      lien.className = "pill-light";
      lien.type = "button";
      lien.textContent = "Ouvrir le catalogue";
      lien.addEventListener("click", ouvrirCatalogue);
      vide.appendChild(document.createElement("br"));
      vide.appendChild(lien);
      sectionPiper.appendChild(vide);
    }
    list.appendChild(sectionPiper);

    const sectionPhonon = document.createElement("div");
    sectionPhonon.className = "voice-section";
    sectionPhonon.dataset.famille = "phonon";
    const entetePhonon = enteteSectionVoix(
      "Voix Phonon",
      phononTelechargement.actif
        ? `${phononVoices.length} · ${phononTelechargement.faits}/${phononTelechargement.total}…`
        : String(phononVoices.length),
      "Voix françaises Gradium, hors-ligne, sans clonage");
    const cataloguePhonon = document.createElement("button");
    cataloguePhonon.className = "voice-section-add";
    cataloguePhonon.type = "button";
    cataloguePhonon.textContent = "Catalogue";
    cataloguePhonon.title = "Télécharger ou retirer des voix Phonon (~0,3 Mo la voix)";
    cataloguePhonon.addEventListener("click", () => ouvrirCatalogue("phonon"));
    entetePhonon.appendChild(cataloguePhonon);
    sectionPhonon.appendChild(entetePhonon);
    if (phononVoices.length) {
      phononVoices.forEach((voice) => sectionPhonon.appendChild(phononRow(voice)));
    } else {
      const vide = document.createElement("div");
      vide.className = "voice-section-vide";
      vide.textContent = "Aucune voix Phonon téléchargée.";
      const lien = document.createElement("button");
      lien.className = "pill-light";
      lien.type = "button";
      lien.textContent = "Ouvrir le catalogue";
      lien.addEventListener("click", () => ouvrirCatalogue("phonon"));
      vide.appendChild(document.createElement("br"));
      vide.appendChild(lien);
      sectionPhonon.appendChild(vide);
    }
    list.appendChild(sectionPhonon);
  }

  function enteteSectionVoix(titre, compte, aide) {
    const entete = document.createElement("div");
    entete.className = "voice-section-head";
    const nom = document.createElement("strong");
    nom.textContent = titre;
    const puce = document.createElement("span");
    puce.className = "voice-section-count";
    puce.textContent = compte;
    puce.title = aide;
    entete.append(nom, puce);
    return entete;
  }

  function voiceRow(voice) {
    const row = document.createElement("div");
    row.className = `voice-row${voice.id === selectedId && familleVoix === "clone" ? " selected" : ""}`;
    row.tabIndex = 0;
    row.dataset.vid = voice.id;
    row.setAttribute("role", "button");
    row.setAttribute("aria-label", `Voix ${prettyName(voice.nom)}, ${voice.duree} secondes`);
    row.innerHTML =
      `<span class="orb ${orbClass(voice.id)}" aria-hidden="true"></span>` +
      `<span class="check" aria-hidden="true">✓</span>` +
      `<span class="vname">${prettyName(voice.nom).replace(/</g, "&lt;")}</span>` +
      `<span class="vmeta">${voice.duree} s</span>`;

    const play = document.createElement("button");
    play.className = "play";
    play.type = "button";
    play.setAttribute("aria-label", `Écouter ${prettyName(voice.nom)}`);
    play.innerHTML = ICON_PLAY;
    play.addEventListener("click", (event) => { event.stopPropagation(); togglePreview(voice.id, play); });
    row.appendChild(play);

    const del = document.createElement("button");
    del.className = "vdel";
    del.type = "button";
    del.setAttribute("aria-label", `Supprimer ${prettyName(voice.nom)}`);
    del.innerHTML = ICON_TRASH;
    del.addEventListener("click", (event) => { event.stopPropagation(); deleteVoice(voice.id); });
    row.appendChild(del);

    const rename = document.createElement("button");
    rename.className = "vrename";
    rename.type = "button";
    rename.setAttribute("aria-label", `Renommer ${prettyName(voice.nom)}`);
    rename.textContent = "Renommer";
    rename.addEventListener("click", (event) => { event.stopPropagation(); startRename(voice, row); });
    row.appendChild(rename);

    const activate = () => selectVoice(voice.id);
    row.addEventListener("click", activate);
    row.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") { event.preventDefault(); activate(); }
    });
    row.title = "Clic : sélectionner · double-clic : renommer";
    row.addEventListener("dblclick", (event) => {
      if (event.target.closest(".play, .vdel, .rename-input")) return;
      startRename(voice, row);
    });
    return row;
  }

  function startRename(voice, row) {
    if (renaming) return;
    renaming = true;
    const nameEl = row.querySelector(".vname");
    const input = document.createElement("input");
    input.type = "text";
    input.className = "rename-input";
    input.value = prettyName(voice.nom);
    input.setAttribute("aria-label", "Nouveau nom de la voix");
    nameEl.replaceWith(input);
    input.focus();
    input.select();
    let closed = false;
    const done = (save) => {
      if (closed) return;
      closed = true;
      const value = input.value.trim();
      input.replaceWith(nameEl);
      renaming = false;
      if (!save || !value || value === prettyName(voice.nom)) return;
      fetch(`/api/voix/${voice.id}/renommer`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ nom: value.slice(0, 60) }),
      })
        .then(async (response) => {
          if (!response.ok) throw new Error((await response.json()).detail || "renommage impossible");
          notify("Voix renommée");
          refreshVoices(selectedId);
        })
        .catch((error) => notify(`Renommage impossible : ${error.message}`, "error"));
    };
    input.addEventListener("keydown", (event) => {
      event.stopPropagation();
      if (event.key === "Enter") done(true);
      else if (event.key === "Escape") done(false);
    });
    input.addEventListener("click", (event) => event.stopPropagation());
    input.addEventListener("blur", () => done(true));
  }

  async function selectVoice(id, { silent = false } = {}) {
    setVoiceStatus("Chargement de la voix…");
    try {
      const response = await fetch(`/api/voix/${id}/choisir`, { method: "POST" });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.detail || "voix inconnue");
      selectedId = id;
      voiceReady = true;
      familleVoix = "clone";
      $("transcript").value = payload.transcript || "";
      $("transcript").disabled = false;
      setVoiceStatus(`Voix prête · ${payload.duree} s de référence`, "good");
      if (!silent) notify(`Voix « ${prettyName(payload.nom)} » sélectionnée`);
      setTakeStatus("La cabine est prête — écris ton texte.");
    } catch (error) {
      setVoiceStatus(`Sélection impossible : ${error.message}`, "error");
      return;
    }
    renderVoices();
    updateGenerateState();
  }

  function togglePreview(id, button) {
    if (previewId === id && !previewAudio.paused) {
      previewAudio.pause();
      return;
    }
    if (!previewAudio.paused) previewAudio.pause();
    previewId = id;
    previewAudio.src = `/api/voix/${id}/wav`;
    previewAudio.play().catch(() => notify("Lecture impossible", "error"));
  }

  function paintPlayButtons() {
    document.querySelectorAll(".voice-row").forEach((row) => {
      const play = row.querySelector(".play");
      if (!play) return;
      const id = row.dataset.vid;
      play.innerHTML = id && id === previewId && !previewAudio.paused ? ICON_PAUSE : ICON_PLAY;
    });
  }

  function bindPreviewEvents() {
    previewAudio.addEventListener("play", () => { $("resultat").pause(); if (lectureLive) arreterLecture(); paintPlayButtons(); paintTakeButtons(); });
    previewAudio.addEventListener("pause", () => { paintPlayButtons(); paintTakeButtons(); });
    previewAudio.addEventListener("ended", () => { paintPlayButtons(); paintTakeButtons(); });
    $("resultat").addEventListener("play", () => { previewAudio.pause(); if (lectureLive) arreterLecture(); });
  }

  async function deleteVoice(id) {
    const voice = voices.find((v) => v.id === id);
    if (!window.confirm(`Supprimer la voix « ${prettyName(voice?.nom)} » et son clip de référence ?`)) return;
    try {
      const response = await fetch(`/api/voix/${id}`, { method: "DELETE" });
      if (!response.ok) throw new Error((await response.json()).detail || "suppression impossible");
      if (id === selectedId) {
        selectedId = null;
        voiceReady = false;
        $("transcript").value = "";
        $("transcript").disabled = true;
        updateGenerateState();
      }
      notify("Voix supprimée");
      refreshVoices();
    } catch (error) {
      notify(`Suppression impossible : ${error.message}`, "error");
    }
  }

  /* ---------------------- Ajouter une voix ---------------------- */
  function setAddBusy(busy) {
    $("ajouterFichier").disabled = busy;
    $("ajouterMicro").disabled = busy;
  }

  async function loadVoice(file) {
    if (shuttingDown) return;
    setAddBusy(true);
    const label = prettyName(file.name || "enregistrement");
    setVoiceStatus(`Préparation de « ${label} » : conversion + transcription…`);
    notify(`Analyse de « ${label} » — la transcription peut prendre un moment.`);
    try {
      const form = new FormData();
      form.append("audio", file);
      const response = await fetch("/api/voix", { method: "POST", body: form });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.detail || "import impossible");
      await refreshVoices(payload.id);
      notify(`Voix « ${label} » ajoutée à la bibliothèque`);
    } catch (error) {
      if (!shuttingDown) {
        setVoiceStatus(`Import impossible : ${error.message}`, "error");
        notify(`Import impossible : ${error.message}`, "error");
      }
    } finally {
      setAddBusy(false);
    }
  }

  /* ---------------------- Enregistrement micro ---------------------- */
  function micLevelLoop(bars) {
    if (!micAnalyser) return;
    const data = new Uint8Array(micAnalyser.frequencyBinCount);
    const tick = () => {
      if (!micAnalyser) return;
      micAnalyser.getByteFrequencyData(data);
      let sum = 0;
      for (let i = 0; i < 24; i += 1) sum += data[i] / 255;
      const energy = Math.min(1, (sum / 24) * 1.9);
      bars.forEach((bar, index) => {
        bar.style.height = `${Math.max(3, energy * (10 + index * 2.4))}px`;
      });
      micRaf = requestAnimationFrame(tick);
    };
    micRaf = requestAnimationFrame(tick);
  }

  function insertRecordingRow() {
    const row = document.createElement("div");
    row.className = "voice-row recording-row";
    row.id = "recordingRow";
    row.innerHTML =
      '<span class="rec-dot" aria-hidden="true"></span>' +
      '<span>Enregistrement…</span>' +
      '<span class="rec-time" id="recTime">0 s</span>' +
      '<div class="rec-level" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></div>';
    const stop = document.createElement("button");
    stop.className = "pill-light";
    stop.type = "button";
    stop.style.marginLeft = "auto";
    stop.textContent = "Arrêter";
    stop.addEventListener("click", () => recorder?.state === "recording" && recorder.stop());
    row.appendChild(stop);
    $("voiceList").prepend(row);
    return [...row.querySelectorAll(".rec-level i")];
  }

  async function toggleRecording() {
    if (shuttingDown) return;
    if (recorder?.state === "recording") { recorder.stop(); return; }
    try {
      recordingStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const Context = window.AudioContext || window.webkitAudioContext;
      const context = audioContext();
      context.resume();
      const source = context.createMediaStreamSource(recordingStream);
      micAnalyser = context.createAnalyser();
      micAnalyser.fftSize = 256;
      micAnalyser.smoothingTimeConstant = 0.6;
      source.connect(micAnalyser);

      const mimeType = ["audio/mp4", "audio/webm;codecs=opus", "audio/webm"].find((type) => MediaRecorder.isTypeSupported(type));
      const chunks = [];
      recorder = new MediaRecorder(recordingStream, mimeType ? { mimeType } : undefined);
      recorder.addEventListener("dataavailable", (event) => chunks.push(event.data));
      recorder.addEventListener("stop", () => {
        clearInterval(recordingClock);
        cancelAnimationFrame(micRaf);
        micAnalyser = null;
        recordingStream?.getTracks().forEach((track) => track.stop());
        recordingStream = null;
        $("recordingRow")?.remove();
        setAddBusy(false);
        const ext = (recorder.mimeType || "").includes("mp4") ? "m4a" : "webm";
        const file = new File(chunks, `prise-${new Date().toISOString().slice(11, 19).replaceAll(":", "")}.${ext}`, { type: recorder.mimeType });
        loadVoice(file);
      }, { once: true });
      recorder.start();
      setAddBusy(true);
      const bars = insertRecordingRow();
      micLevelLoop(bars);
      recordingSeconds = 0;
      recordingClock = setInterval(() => {
        recordingSeconds += 1;
        $("recTime").textContent = `${recordingSeconds} s`;
      }, 1000);
    } catch (error) {
      setAddBusy(false);
      notify(`Micro indisponible : ${error.message}`, "error");
    }
  }

  function audioContext() {
    toggleRecording.context ??= new (window.AudioContext || window.webkitAudioContext)();
    return toggleRecording.context;
  }

  /* ---------------------- Génération ---------------------- */
  async function createTake() {
    if (shuttingDown) return;
    const text = $("texte").value.trim();
    const voixOk = voixActiveOk();
    if (!voixOk || !text || generating) return;
    setGenerating(true);
    $("resultPanel").classList.remove("show");
    $("progress").style.width = "0%";
    setTakeStatus("La prise entre en cabine…");

    const corps = corpsVoix({ texte: text, vitesse: speed, tonalite, transcript: $("transcript").value });
    try {
      const response = await fetch("/api/generer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(corps),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.detail || "génération impossible");
      await watchTake(payload.job, text);
    } catch (error) {
      if (shuttingDown) return;
      setGenerating(false);
      setTakeStatus(`Erreur : ${error.message}`, "error");
      notify(`Génération impossible : ${error.message}`, "error");
    }
  }

  async function watchTake(jobId, text) {
    const predicted = Math.max(45, (text.length / 15 / speed) * 15);
    const timer = setInterval(async () => {
      if (shuttingDown) { clearInterval(timer); return; }
      try {
        const response = await fetch(`/api/job/${jobId}`);
        const job = await response.json();
        const elapsed = job.ecoule || 0;
        $("genererLabel").textContent = `Rendu… ${elapsed} s`;
        $("progress").style.width = `${Math.min(96, Math.round((elapsed / (predicted + 24)) * 100))}%`;
        if (job.etat === "chargement") {
          setTakeStatus(`Le modèle chauffe la cabine · ${elapsed} s`);
          setPanelStatus(`Modèle en chargement · ${elapsed} s`, true);
        } else if (job.etat === "generation") {
          setTakeStatus(`La prise se construit · ${elapsed} s écoulées`);
          setPanelStatus(`Rendu en cours · ${elapsed} s`, true);
        }
        if (job.etat === "erreur") throw new Error(job.erreur || "rendu interrompu");
        if (job.etat !== "pret") return;

        clearInterval(timer);
        $("progress").style.width = "100%";
        setTimeout(() => { $("progress").style.width = "0%"; }, 1000);
        setGenerating(false);
        const url = `/api/audio/${job.fichier}`;
        $("resultat").src = url;
        $("telecharger").href = url;
        $("resultPanel").classList.add("show");
        setTakeStatus(`Prise finalisée · ${job.duree} s`, "good");
        setPanelStatus(`Prise prête · ${job.duree} s d'audio`);
        notify("Prise finalisée, à l'écoute.");
        refreshAudios();
        try { await $("resultat").play(); } catch (_) { /* autoplay bloqué : le lecteur reste là */ }
      } catch (error) {
        if (shuttingDown) { clearInterval(timer); return; }
        clearInterval(timer);
        setGenerating(false);
        $("progress").style.width = "0%";
        setTakeStatus(`Erreur : ${error.message}`, "error");
        notify(`Rendu interrompu : ${error.message}`, "error");
      }
    }, 1000);
  }

  /* ---------------------- Lecture au fil de l'eau ---------------------- */
  // Le texte se lit pendant qu'il se synthétise : le serveur le découpe en
  // phrases, la première s'écoute dès qu'elle est prête, les suivantes se
  // préparent pendant ce temps. La voix clonée garde son cache chaud d'une
  // phrase à l'autre ; une voix Piper répond en une fraction de seconde.
  const liveAudio = new Audio();
  const livePrefetch = new Map();

  function liveStatut(message, tone = "") {
    $("liveDetail").textContent = message;
    $("liveDetail").className = tone;
  }

  function liveBouton(actif) {
    updateGenerateState();
    if (actif) $("lireLabel").textContent = "Arrêter";
  }

  function arreterLecture() {
    const courant = lectureLive;
    lectureLive = null;
    liveAudio.pause();
    liveAudio.removeAttribute("src");
    livePrefetch.forEach((audio) => { audio.src = ""; });
    livePrefetch.clear();
    $("livePanel").hidden = true;
    liveBouton(false);
    if (courant) fetch(`/api/lire/${courant.id}/arreter`, { method: "POST" }).catch(() => {});
  }

  async function attendrePhrase(id, index) {
    for (let essai = 0; essai < 2400; essai += 1) {   // ~12 minutes au pire
      if (!lectureLive || lectureLive.id !== id) return null;
      const response = await fetch(`/api/lire/${id}`);
      const etat = await response.json();
      if (!response.ok) throw new Error(etat.detail || "lecture interrompue");
      if (etat.etat === "erreur") throw new Error(etat.erreur || "synthèse impossible");
      if (etat.etat === "arrete") return null;
      if ((etat.prets || 0) > index) return etat;
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    throw new Error("la synthèse ne répond plus");
  }

  function precharger(id, index) {
    if (livePrefetch.has(index)) return;
    const audio = new Audio();
    audio.preload = "auto";
    audio.src = `/api/lire/${id}/${index}`;
    livePrefetch.set(index, audio);
  }

  async function jouerLecture() {
    const lecture = lectureLive;
    if (!lecture) return;
    for (let index = 0; index < lecture.total; index += 1) {
      if (lectureLive !== lecture) return;
      $("liveTitre").textContent = `Lecture · phrase ${index + 1} / ${lecture.total}`;
      liveStatut(index === 0 ? "La première phrase arrive…" : "La suite se prépare…");
      const etat = await attendrePhrase(lecture.id, index);
      if (!etat || lectureLive !== lecture) return;
      const secondes = etat.secondes != null ? ` · préparée en ${String(etat.secondes).replace(".", ",")} s` : "";
      liveStatut(`${lecture.moteur === "piper" ? "Voix Piper" : "Voix clonée"}${secondes}`);
      livePrefetch.delete(index);
      liveAudio.src = `/api/lire/${lecture.id}/${index}`;
      await new Promise((resolve, reject) => {
        liveAudio.addEventListener("ended", resolve, { once: true });
        liveAudio.addEventListener("error", () => reject(new Error("lecture audio impossible")), { once: true });
        liveAudio.play().catch(reject);
      });
      if (lectureLive !== lecture) return;
      $("liveBar").style.width = `${Math.round(((index + 1) / lecture.total) * 100)}%`;
      if (index + 1 < lecture.total) precharger(lecture.id, index + 1);
    }
    if (lectureLive === lecture) {
      lectureLive = null;
      liveBouton(false);
      liveStatut("Lecture terminée.", "saved");
      $("liveTitre").textContent = "Lecture au fil de l’eau";
      setTimeout(() => { if (!lectureLive) $("livePanel").hidden = true; }, 2500);
    }
  }

  // Lecture d'un chapitre de livre au fil de l'eau : chaque phrase part avec la
  // voix de son rôle, sans génération préalable ni attente du chapitre entier.
  async function lireChapitre(book, chapterNum, lignes, bouton, statut) {
    const cle = `${book.id}:${chapterNum}`;
    if (lectureLive?.chapitre === cle) { arreterLecture(); bouton.textContent = "Lire en direct"; return; }
    if (lectureLive) arreterLecture();
    if (chapterPlaybackAudio) { chapterPlaybackAudio.pause(); chapterPlaybackAudio = null; }
    if (!lignes.length) {
      statut.className = "chapter-status dirty";
      statut.textContent = "Passe en vue comparaison pour lire le chapitre en direct.";
      return;
    }
    const segments = lignes.map((ligne) => {
      const speaker = ligne.dataset.speaker;
      const referenceId = book.voix_assignees?.[speaker] || "";
      const reglages = reglagesVoix(book, speaker);
      const texte = ligne.querySelector(".cl-text")?.textContent || "";
      const piper = referenceId.match(/^piper:([^:]+)(?::(\d+))?$/);
      const phonon = referenceId.match(/^phonon:([A-Za-z0-9_-]+)$/);
      return piper
        ? { texte, piper_voix: piper[1], piper_locuteur: Number(piper[2] || 0), ...reglages }
        : phonon
          ? { texte, phonon_voix: phonon[1], ...reglages }
          : { texte, reference_id: referenceId, ...reglages };
    }).filter((segment) => segment.texte.trim() && (segment.piper_voix || segment.phonon_voix || segment.reference_id));
    if (!segments.length) {
      statut.className = "chapter-status dirty";
      statut.textContent = "Aucune voix associée aux rôles du chapitre.";
      return;
    }
    bouton.textContent = "Arrêter la lecture";
    statut.className = "chapter-status";
    statut.textContent = "Préparation de la lecture…";
    try {
      const response = await fetch("/api/lire", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ segments }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.detail || "lecture impossible");
      lectureLive = { id: payload.lecture, total: payload.total, moteur: payload.moteur, chapitre: cle };
      await jouerLectureChapitre(lectureLive, statut);
      if (!lectureLive) return;               // arrêt demandé par l'utilisateur
      statut.className = "chapter-status saved";
      statut.textContent = "Lecture du chapitre terminée.";
      lectureLive = null;
    } catch (error) {
      lectureLive = null;
      statut.className = "chapter-status dirty";
      statut.textContent = `Lecture impossible : ${error.message}`;
    } finally {
      bouton.textContent = "Lire en direct";
    }
  }

  async function jouerLectureChapitre(lecture, statut) {
    for (let index = 0; index < lecture.total; index += 1) {
      if (lectureLive !== lecture) return;
      statut.textContent = `Lecture · phrase ${index + 1} / ${lecture.total}`;
      const etat = await attendrePhrase(lecture.id, index);
      if (!etat || lectureLive !== lecture) return;
      livePrefetch.delete(index);
      liveAudio.src = `/api/lire/${lecture.id}/${index}`;
      await new Promise((resolve, reject) => {
        liveAudio.addEventListener("ended", resolve, { once: true });
        liveAudio.addEventListener("error", () => reject(new Error("lecture audio impossible")), { once: true });
        liveAudio.play().catch(reject);
      }).catch(() => {});
      if (lectureLive !== lecture) return;
      if (index + 1 < lecture.total) precharger(lecture.id, index + 1);
    }
  }

  async function demarrerLecture() {    if (lectureLive) { arreterLecture(); return; }
    if (shuttingDown || generating) return;
    const text = $("texte").value.trim();
    const voixOk = voixActiveOk();
    if (!text || !voixOk) return;
    const corps = corpsVoix({ texte: text, vitesse: speed, tonalite, transcript: $("transcript").value });
    $("resultat").pause();
    previewAudio.pause();
    $("livePanel").hidden = false;
    $("liveBar").style.width = "0%";
    $("liveTitre").textContent = "Lecture au fil de l’eau";
    liveStatut("Préparation de la lecture…");
    try {
      const response = await fetch("/api/lire", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(corps),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.detail || "lecture impossible");
      lectureLive = { id: payload.lecture, total: payload.total, moteur: payload.moteur };
      liveBouton(true);
      await jouerLecture();
    } catch (error) {
      lectureLive = null;
      liveBouton(false);
      liveStatut(`Lecture impossible : ${error.message}`, "error");
      notify(`Lecture impossible : ${error.message}`, "error");
    }
  }

  /* ---------------------- Modèles téléchargeables ---------------------- */
  let moteurActif = "";
  async function refreshModeles() {
    if (shuttingDown) return;
    let payload;
    let voixPiper = { voix: [] };
    let voixPhonon = { voix: [] };
    try {
      [payload, voixPiper, voixPhonon] = await Promise.all([
        fetch("/api/modeles").then((r) => r.json()),
        fetch("/api/piper/voix").then((r) => r.json()).catch(() => ({ voix: [] })),
        fetch("/api/phonon/voix").then((r) => r.json()).catch(() => ({ voix: [] })),
      ]);
    } catch (_) {
      return;
    }
    piperVoices = voixPiper.voix || [];
    phononVoices = voixPhonon.voix || [];
    modelesCatalogue = payload.modeles || [];
    const list = $("modelesList");
    list.textContent = "";
    let enCours = false;
    const groups = {
      tts: { titre: "Text-to-speech", icone: ICON_SPEAKER,
             aide: "Les moteurs qui lisent ton texte à voix haute — ta voix clonée ou des voix prêtes à l'emploi." },
      transcription: { titre: "Speech-to-text", icone: ICON_WAVE,
                       aide: "Les modèles qui recopient un audio en texte — ils transcrivent automatiquement tes clips de clonage." },
      categorisation: { titre: "Catégorisation", icone: ICON_TAG,
                        aide: "Les petits modèles d'analyse locale — ils repèrent les dialogues pour vérifier l'attribution des voix." },
    };
    let lastCategory = "";
    let lastRole = "";
    (payload.modeles || []).forEach((m) => {
      const category = m.categorie || "tts";
      if (category !== lastCategory) {
        const groupe = groups[category] || { titre: category, icone: "", aide: "" };
        const heading = document.createElement("div");
        heading.className = "models-category";
        const icone = document.createElement("span");
        icone.className = "models-category-icon";
        icone.innerHTML = groupe.icone;
        const titres = document.createElement("span");
        titres.className = "models-category-textes";
        const titre = document.createElement("strong");
        titre.textContent = groupe.titre;
        const aide = document.createElement("small");
        aide.textContent = groupe.aide;
        titres.append(titre, aide);
        heading.append(icone, titres);
        list.appendChild(heading);
        lastCategory = category;
        lastRole = "";
      }
      // TTS : distinguer clairement clonage (ta voix) et voix prêtes à l'emploi
      const role = m.role || (category === "tts" ? "clonage" : category);
      if (category === "tts" && role !== lastRole) {
        const sous = document.createElement("div");
        sous.className = "models-sous-categorie";
        sous.textContent = role === "clonage"
          ? "Clonage — le moteur dit ton texte avec ta voix"
          : "Voix prêtes à l'emploi — sans clonage, catalogue téléchargeable";
        list.appendChild(sous);
        lastRole = role;
      }
      const item = document.createElement("div");
      item.className = "model-item";
      const titres = document.createElement("div");
      titres.className = "model-titres";
      const link = document.createElement("a");
      link.href = `https://huggingface.co/${m.repo}`;
      link.target = "_blank";
      link.rel = "noopener";
      link.textContent = `${m.label} · ${m.taille}`;
      titres.appendChild(link);
      if (m.resume) {
        const resume = document.createElement("small");
        resume.className = "model-resume";
        resume.textContent = m.resume;
        titres.appendChild(resume);
      }
      const actions = document.createElement("div");
      actions.className = "model-actions";
      if (m.etat === "en_cours") {
        const btn = document.createElement("button");
        btn.className = "model-delete";
        btn.type = "button";
        btn.textContent = "Installation…";
        btn.disabled = true;
        enCours = true;
        actions.appendChild(btn);
      } else if (m.installe) {
        if (m.actif) {
          const actif = document.createElement("span");
          actif.className = "model-actif";
          actif.textContent = "● Actif";
          actions.appendChild(actif);
          const desactiver = document.createElement("button");
          desactiver.className = "model-desactiver";
          desactiver.type = "button";
          desactiver.textContent = "Désactiver";
          desactiver.title = "Éteint ce modèle et libère sa mémoire — réactivable à tout moment";
          desactiver.addEventListener("click", () => desactiverModele(m.id));
          actions.appendChild(desactiver);
        } else {
          const activer = document.createElement("button");
          activer.className = "model-activer";
          activer.type = "button";
          activer.textContent = "Activer";
          activer.title = "Charge ce modèle en mémoire pour pouvoir l'utiliser";
          activer.addEventListener("click", () => category === "tts" ? switchEngine(m.moteur) : activerModele(m.id));
          actions.appendChild(activer);
        }
        if (!m.core) {
          const suppr = document.createElement("button");
          suppr.className = "model-suppr";
          suppr.type = "button";
          suppr.textContent = "Supprimer";
          suppr.addEventListener("click", () => supprimerModele(m.id));
          actions.appendChild(suppr);
        }
      } else {
        const btn = document.createElement("button");
        btn.className = m.etat === "erreur" ? "model-relancer" : "model-installer";
        btn.type = "button";
        btn.textContent = m.etat === "erreur" ? "Réessayer" : "Installer";
        if (m.etat === "erreur") btn.title = `Échec : ${m.erreur || "erreur"} — clique pour réessayer`;
        else btn.title = "Télécharge les poids dans le cache local, puis active le modèle";
        btn.addEventListener("click", () => installerModele(m.id));
        actions.appendChild(btn);
      }
      item.append(titres, actions);
      if (m.etat === "erreur") {
        const erreur = document.createElement("div");
        erreur.className = "model-erreur";
        // les URL du message deviennent de vrais liens cliquables
        const morceaux = String(m.erreur || "").split(/(https?:\/\/[^\s·]+)/g);
        morceaux.forEach((morceau) => {
          if (/^https?:\/\//.test(morceau)) {
            const a = document.createElement("a");
            a.href = morceau;
            a.target = "_blank";
            a.rel = "noopener";
            a.textContent = morceau.replace(/^https?:\/\//, "").replace(/\/$/, "");
            erreur.appendChild(a);
          } else {
            erreur.appendChild(document.createTextNode(morceau));
          }
        });
        item.appendChild(erreur);
        if (m.aide === "gated") {
          const guide = document.createElement("div");
          guide.className = "model-guide";
          const lienModele = m.lien_modele || `https://huggingface.co/${m.repo}`;
          const lienToken = m.lien_token || "https://huggingface.co/settings/tokens";
          const bouton = (url, libelle, titre) => {
            const a = document.createElement("a");
            a.href = url;
            a.target = "_blank";
            a.rel = "noopener";
            a.className = "pill-light";
            a.style.textDecoration = "none";
            a.textContent = libelle;
            a.title = titre || url;
            return a;
          };
          const texte = [];
          if (m.compte_hf) {
            texte.push(`Token enregistré (compte <b>${m.compte_hf}</b>) — il reste une étape :`);
            texte.push("clique <b>« Page du modèle »</b>, puis <b>« Agree and access repository »</b> avec ce compte.");
          } else {
            texte.push("Une seule fois :");
            texte.push("1. <b>« Page du modèle »</b> → <b>« Agree and access repository »</b> (connecté à ton compte HF)");
            texte.push("2. <b>« Page des tokens »</b> → <i>Create new token</i> → type <b>Read</b> → copie le <code>hf_…</code>");
            texte.push("3. Colle-le juste ici et clique <b>« Enregistrer le token et installer »</b>");
          }
          const lignes = document.createElement("div");
          lignes.innerHTML = texte.join("<br>");
          const actionsGuide = document.createElement("div");
          actionsGuide.style.cssText = "display:flex;gap:8px;flex-wrap:wrap;margin-top:6px";
          actionsGuide.append(
            bouton(lienModele, "Page du modèle", "Ouvrir la page du modèle — accepter les conditions"),
            bouton(lienToken, "Page des tokens", "Créer un token Hugging Face (Read)"),
          );
          guide.append(lignes, actionsGuide);
          // champ token directement dans la carte : plus besoin de chercher Réglages
          const ligneToken = document.createElement("div");
          ligneToken.style.cssText = "display:flex;gap:8px;flex-wrap:wrap;margin-top:8px;align-items:center";
          const champ = document.createElement("input");
          champ.type = "password";
          champ.placeholder = "hf_… (ton token Hugging Face)";
          champ.autocomplete = "off";
          champ.spellcheck = false;
          champ.style.cssText = "flex:1;min-width:180px;padding:6px 9px;border:1px solid var(--line-2);border-radius:6px;font:12px/1.4 var(--text,inherit);background:var(--white,transparent);color:inherit";
          const envoyer = document.createElement("button");
          envoyer.className = "model-installer";
          envoyer.type = "button";
          envoyer.textContent = "Enregistrer le token et installer";
          const statutToken = document.createElement("span");
          statutToken.className = "chapter-status";
          envoyer.addEventListener("click", async () => {
            const jeton = champ.value.trim();
            if (!jeton) {
              statutToken.textContent = "Colle d’abord ton token hf_….";
              statutToken.className = "chapter-status dirty";
              return;
            }
            envoyer.disabled = true;
            statutToken.textContent = "Enregistrement du token…";
            statutToken.className = "chapter-status";
            try {
              const r = await fetch("/api/hf/token", {
                method: "POST", headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ token: jeton }),
              });
              const p = await r.json();
              if (!r.ok) throw new Error(p.detail || "token refusé");
              champ.value = "";
              if (!p.valide) {
                statutToken.textContent = "Token refusé par Hugging Face — vérifie-le sur la page des tokens.";
                statutToken.className = "chapter-status dirty";
              } else {
                statutToken.textContent = `Token enregistré (compte ${p.compte}) — installation…`;
                statutToken.className = "chapter-status saved";
              }
              rafraichirHfStatut();
              await installerModele(m.id);
            } catch (error) {
              statutToken.textContent = error.message;
              statutToken.className = "chapter-status dirty";
            } finally {
              envoyer.disabled = false;
            }
          });
          ligneToken.append(champ, envoyer);
          guide.append(ligneToken, statutToken);
          item.appendChild(guide);
        }
      }
      list.appendChild(item);
      const engine = document.querySelector(`.engine[data-moteur="${m.moteur}"]`);
      if (engine) engine.classList.toggle("hidden", !m.installe);
    });
    if (enCours || phononTelechargement.actif) setTimeout(refreshModeles, 2000);
  }

  async function installerModele(id, relancerMoteur = false) {
    try {
      const response = await fetch(`/api/modeles/${id}/installer`, { method: "POST" });
      if (!response.ok) throw new Error((await response.json()).detail || "installation impossible");
      notify("Installation du composant lancée…");
      if (relancerMoteur) {
        $("installerDependance").disabled = true;
        $("installerDependance").textContent = "Installation…";
        const deadline = Date.now() + 15 * 60_000;
        while (Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 2000));
          const models = await (await fetch("/api/modeles")).json();
          const model = (models.modeles || []).find((item) => item.id === id);
          if (model?.etat === "erreur") throw new Error(model.erreur || "installation impossible");
          if (model?.etat === "pret") {
            $("recuperationMoteur").hidden = true;
            const selected = (models.modeles || []).find((item) => item.id === id);
            if (selected?.categorie === "tts") await switchEngine(selected.moteur);
            else await activerModele(id);
            refreshModeles();
            return;
          }
        }
        throw new Error("délai d’installation dépassé");
      }
      refreshModeles();
    } catch (error) {
      $("installerDependance").disabled = false;
      notify(`Installation impossible : ${error.message}`, "error");
      refreshSystem();
    }
  }

  async function activerModele(id) {
    try {
      const response = await fetch(`/api/modeles/${id}/activer`, { method: "POST" });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.detail || "activation impossible");
      notify("Modèle activé.");
      refreshModeles();
    } catch (error) { notify(`Activation impossible : ${error.message}`, "error"); }
  }

  async function desactiverModele(id) {
    try {
      const response = await fetch(`/api/modeles/${id}/desactiver`, { method: "POST" });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.detail || "désactivation impossible");
      notify("Modèle éteint — sa mémoire est libérée.");
      refreshModeles();
      refreshSystem();
    } catch (error) { notify(`Désactivation impossible : ${error.message}`, "error"); }
  }

  async function supprimerModele(id) {
    if (!window.confirm("Supprimer ce modèle du cache local ?")) return;
    try {
      const response = await fetch(`/api/modeles/${id}`, { method: "DELETE" });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.detail || "suppression impossible");
      notify("Modèle supprimé du cache local.");
      refreshModeles();
    } catch (error) {
      notify(`Suppression impossible : ${error.message}`, "error");
    }
  }

  async function rafraichirHfStatut() {
    try {
      const payload = await (await fetch("/api/hf/token")).json();
      if (payload.valide) {
        $("hfStatut").textContent = `Token enregistré · compte ${payload.compte}`;
        $("hfStatut").className = "chapter-status saved";
      } else if (payload.configure) {
        $("hfStatut").textContent = "Token enregistré mais refusé par Hugging Face — crée-en un nouveau (Read).";
        $("hfStatut").className = "chapter-status dirty";
      } else {
        $("hfStatut").textContent = "Aucun token enregistré — nécessaire pour les modèles protégés (Phonon FR).";
        $("hfStatut").className = "chapter-status";
      }
    } catch (_) {
      // serveur occupé : le statut se rafraîchira au prochain passage
    }
  }

  async function enregistrerHfToken() {
    const token = $("hfChamp").value.trim();
    $("hfBouton").disabled = true;
    $("hfStatut").textContent = "Enregistrement…";
    $("hfStatut").className = "chapter-status";
    try {
      const response = await fetch("/api/hf/token", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.detail || "enregistrement impossible");
      $("hfChamp").value = "";
      if (!payload.configure) {
        $("hfStatut").textContent = "Token retiré.";
        $("hfStatut").className = "chapter-status";
      } else if (payload.valide) {
        $("hfStatut").textContent = `Token enregistré · compte ${payload.compte} — relance Installer.`;
        $("hfStatut").className = "chapter-status saved";
      } else {
        $("hfStatut").textContent = "Token refusé par Hugging Face — vérifie-le et réessaie.";
        $("hfStatut").className = "chapter-status dirty";
      }
      notify(payload.configure ? "Token Hugging Face enregistré." : "Token Hugging Face retiré.");
      refreshModeles();
    } catch (error) {
      $("hfStatut").textContent = error.message;
      $("hfStatut").className = "chapter-status dirty";
    } finally {
      $("hfBouton").disabled = false;
    }
  }

  /* ---------------------- Voix → Texte (transcription) ---------------------- */
  let transcribeJob = null;
  let transcribeTimer = null;
  let transcribeNom = "";

  async function chargerModelesTranscription() {
    const select = $("transcribeModele");
    if (!select) return;
    const modeles = (modelesCatalogue || []).filter((m) => m.categorie === "transcription");
    select.textContent = "";
    modeles.forEach((m) => {
      const option = document.createElement("option");
      option.value = m.id;
      option.textContent = `${m.label}${m.installe ? "" : " — à installer"}`;
      option.disabled = !m.installe;
      if (m.actif) option.selected = true;
      select.appendChild(option);
    });
    const installe = modeles.find((m) => m.installe);
    if (installe && !modeles.some((m) => m.actif && m.installe)) select.value = installe.id;
  }

  function setTranscribeStatut(texte, ton = "") {
    const zone = $("transcribeStatut");
    zone.textContent = texte;
    zone.className = `chapter-status ${ton}`;
  }

  async function transcrireFichier(fichier) {
    if (!fichier) return;
    const modele = $("transcribeModele").value;
    if (!modele) {
      setTranscribeStatut("Aucun modèle de transcription installé — onglet Moteurs.", "error");
      return;
    }
    clearInterval(transcribeTimer);
    const choisie = (modelesCatalogue || []).find((m) => m.id === modele);
    if (choisie && !choisie.actif) {
      try {
        await fetch(`/api/modeles/${encodeURIComponent(modele)}/activer`, { method: "POST" });
      } catch (_) { /* la transcription dira si le modèle manque */ }
    }
    transcribeNom = fichier.name || "transcription";
    setTranscribeStatut(`Transcription de « ${transcribeNom} »… (${(fichier.size / 1e6).toFixed(1)} Mo)`);
    $("transcribeCopier").disabled = true;
    $("transcribeTelecharger").disabled = true;
    $("transcribeResultat").value = "";
    const corps = new FormData();
    corps.append("audio", fichier);
    let job;
    try {
      const reponse = await fetch("/api/transcrire", { method: "POST", body: corps });
      const payload = await reponse.json();
      if (!reponse.ok) throw new Error(payload.detail || "transcription impossible");
      job = payload.job;
    } catch (error) {
      setTranscribeStatut(error.message, "error");
      return;
    }
    transcribeJob = job;
    let debut = Date.now();
    transcribeTimer = window.setInterval(async () => {
      try {
        const etat = await (await fetch(`/api/job/${job}`)).json();
        const ecoule = Math.round((Date.now() - debut) / 1000);
        if (etat.etat === "pret") {
          clearInterval(transcribeTimer);
          transcribeTimer = null;
          $("transcribeResultat").value = etat.texte || "";
          $("transcribeCopier").disabled = false;
          $("transcribeTelecharger").disabled = !etat.texte;
          const mots = (etat.texte || "").trim().split(/\s+/).filter(Boolean).length;
          setTranscribeStatut(`${mots} mots transcrits en ${ecoule} s · ${etat.nom || transcribeNom}`, "saved");
          notify("Transcription terminée.");
        } else if (etat.etat === "erreur") {
          clearInterval(transcribeTimer);
          transcribeTimer = null;
          setTranscribeStatut(etat.erreur || "transcription échouée", "error");
        } else {
          setTranscribeStatut(`Transcription en cours… ${ecoule} s`, "");
        }
      } catch (_) { /* une passe ratée n'arrête pas le suivi */ }
    }, 1200);
  }

  function bindTranscribeEvents() {
    const input = $("transcribeFichier");
    const zone = $("transcrireZone");
    if (!input || !zone) return;
    $("transcribeChoisir").addEventListener("click", () => input.click());
    input.addEventListener("change", () => {
      const fichier = input.files && input.files[0];
      input.value = "";
      transcrireFichier(fichier);
    });
    ["dragenter", "dragover"].forEach((type) => zone.addEventListener(type, (event) => {
      event.preventDefault();
      zone.classList.add("survol");
    }));
    ["dragleave", "drop"].forEach((type) => zone.addEventListener(type, (event) => {
      event.preventDefault();
      zone.classList.remove("survol");
    }));
    zone.addEventListener("drop", (event) => {
      const fichier = event.dataTransfer?.files?.[0];
      transcrireFichier(fichier);
    });
    $("transcribeCopier").addEventListener("click", async () => {
      const texte = $("transcribeResultat").value;
      if (!texte) return;
      try {
        await navigator.clipboard.writeText(texte);
        notify("Texte copié.");
      } catch (_) {
        $("transcribeResultat").select();
        document.execCommand("copy");
        notify("Texte copié.");
      }
    });
    $("transcribeTelecharger").addEventListener("click", () => {
      const texte = $("transcribeResultat").value;
      if (!texte) return;
      const lien = document.createElement("a");
      lien.href = URL.createObjectURL(new Blob([texte], { type: "text/plain;charset=utf-8" }));
      lien.download = `${(transcribeNom || "transcription").replace(/\.[^.]+$/, "")}.txt`;
      lien.click();
      URL.revokeObjectURL(lien.href);
    });
    $("transcribeModele").addEventListener("change", async () => {
      const modele = $("transcribeModele").value;
      if (!modele) return;
      try {
        await fetch(`/api/modeles/${encodeURIComponent(modele)}/activer`, { method: "POST" });
        notify("Modèle de transcription activé.");
      } catch (_) { /* silencieux : l'état reste visible dans Moteurs */ }
    });
  }

  /* ---------------------- Livres & audiobooks ---------------------- */
  let books = [];
  let libraryVoices = null;
  let pageLivre = null;             // id du livre dont la page dédiée est ouverte
  let chapitreOuvert = null;        // numéro du chapitre consulté dans la page
  const modesChapitre = new Map();  // "id:num" -> "colore" | "brut" | "editer"
  const chapterTexts = new Map();    // "id:num" -> texte servi par le serveur
  const chapterSources = new Map();  // "id:num" -> texte d'origine conservé côté serveur
  const chapterDrafts = new Map();   // "id:num" -> {texte, titre, dirty, savedAt}
  const chapterPainters = new Map(); // "id:num" -> rafraîchit l'éditeur affiché
  const analysesVues = new Set();    // id des livres dont l'analyse terminée a purgé le cache
  let premierRenduLivres = true;     // le premier rendu n'annonce pas les analyses déjà faites
  const BOOKS_HINT = "Dépose un EPUB : découpé en chapitres sur ce Mac, prêt à être narré.";
  const MOTS_PAR_MINUTE = 160;       // débit de narration d'un audiobook français
  const MARQUEUR_VOIX = /^(?:\/\/\/\s*([a-zA-Z0-9_-]+)\s+|\[([a-zA-Z0-9_-]+)\]\s*)/;
  let chapterPlaybackAudio = null;

  function nomVoix(book, id) {
    const voice = (book.cast || []).find((v) => v.id === id);
    if (voice) return voice.nom;
    const inconnu = id.match(/^np(\d+)$/i);
    if (inconnu) return `Voix inconnue ${inconnu[1]}`;
    const piper = String(id).match(/^piper:([^:]+)(?::(\d+))?$/);
    if (piper) {
      const voix = piperVoices.find((v) => v.id === piper[1]);
      if (!voix) return `${piper[1]} (Piper)`;
      const noms = voix.locuteur_noms || {};
      const locuteur = piper[2] != null ? Object.keys(noms).find((n) => String(noms[n]) === piper[2]) : null;
      return `${voix.nom}${locuteur ? ` — ${locuteur}` : ""} (Piper)`;
    }
    const phonon = String(id).match(/^phonon:([A-Za-z0-9_-]+)$/);
    if (phonon) {
      const voix = phononVoices.find((v) => v.id === phonon[1]);
      return voix ? `${voix.nom} (Phonon)` : `${phonon[1]} (Phonon)`;
    }
    return id;
  }

  function dureeEstimee(mots) {
    const minutes = Math.max(1, Math.round(mots / MOTS_PAR_MINUTE));
    if (minutes < 60) return `≈ ${minutes} min`;
    return `≈ ${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, "0")}`;
  }

  async function refreshBooks() {
    try {
      const response = await fetch("/api/livres");
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.detail || "bibliothèque indisponible");
      books = payload.livres || [];
    } catch (_) {
      return;   // serveur absent ou éteint : les cartes déjà affichées restent en place
    }
    renderBooks();
  }

  async function importBook(file) {
    if (shuttingDown) return;
    if (!/\.epub$/i.test(file.name || "")) {
      notify("Seuls les fichiers EPUB sont acceptés.", "error");
      return;
    }
    $("ajouterLivre").disabled = true;
    $("booksSub").textContent = `Analyse de « ${file.name} » : découpage en chapitres…`;
    try {
      const form = new FormData();
      form.append("epub", file);
      const response = await fetch("/api/livres", { method: "POST", body: form });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.detail || "import impossible");
      notify(`« ${payload.titre} » importé : ${payload.chapitres.length} chapitres, ` +
             `${payload.mots.toLocaleString("fr-FR")} mots`);
      await refreshBooks();
    } catch (error) {
      notify(`Import impossible : ${error.message}`, "error");
    } finally {
      $("ajouterLivre").disabled = false;
      $("booksSub").textContent = BOOKS_HINT;
    }
  }

  async function deleteBook(book) {
    if (!window.confirm(`Supprimer « ${book.titre} » et ses ${book.chapitres.length} chapitres ?`)) return;
    try {
      const response = await fetch(`/api/livres/${book.id}`, { method: "DELETE" });
      if (!response.ok) throw new Error((await response.json()).detail || "suppression impossible");
      if (pageLivre === book.id) { pageLivre = null; chapitreOuvert = null; }
      notify("Livre supprimé.");
      refreshBooks();
    } catch (error) {
      notify(`Suppression impossible : ${error.message}`, "error");
    }
  }

  /* ---------------------- Réglages IA (endpoint + clé + modèle) ---------------------- */
  function setIaStatut(message, tone = "") {
    $("iaStatut").textContent = message;
    $("iaStatut").className = `chapter-status ${tone}`;
  }

  let iaProfiles = [];
  let activeIaProfile = "";

  async function loadIaConfig() {
    try {
      const response = await fetch("/api/ia/profils");
      const payload = await response.json();
      if (!response.ok) throw new Error(response.status === 404
        ? "Cette version du serveur ne gère pas encore les profils IA. Redémarre PK Voice Studio."
        : (payload.detail || "impossible de lire les profils IA"));
      iaProfiles = payload.profils || [];
      activeIaProfile = payload.actif || "";
      renderIaProfiles();
      const actif = iaProfiles.find((profil) => profil.id === activeIaProfile);
      if (actif) setIaStatut(`Provider actif : ${actif.nom}`, "saved");
    } catch (error) {
      setIaStatut(error.message || "API IA indisponible.", "dirty");
    }
  }

  function renderIaProfiles() {
    const list = $("iaProviders");
    if (!list) return;
    list.textContent = "";
    if (!iaProfiles.length) {
      const empty = document.createElement("p");
      empty.className = "chapter-stats";
      empty.textContent = "Aucun provider enregistré. Ajoute un service distant ou Ollama local.";
      list.appendChild(empty);
      return;
    }
    iaProfiles.forEach((profil) => {
      const row = document.createElement("div");
      row.className = `ia-provider${profil.id === activeIaProfile ? " actif" : ""}`;
      const info = document.createElement("div");
      const name = document.createElement("strong");
      name.textContent = profil.nom + (profil.id === activeIaProfile ? " · actif" : "");
      const detail = document.createElement("small");
      detail.textContent = `${profil.modele} · ${profil.base_url} · ${profil.cle_masquee || "sans clé"}`;
      info.append(name, detail);
      const actions = document.createElement("div");
      actions.className = "ia-provider-actions";
      if (profil.id !== activeIaProfile) {
        const use = document.createElement("button");
        use.type = "button"; use.className = "ia-small-btn"; use.textContent = "Activer";
        use.addEventListener("click", () => setActiveIaProfile(profil.id));
        actions.appendChild(use);
      }
      const edit = document.createElement("button");
      edit.type = "button"; edit.className = "ia-small-btn"; edit.textContent = "Modifier";
      edit.addEventListener("click", () => {
        $("iaProfileId").value = profil.id;
        $("iaNom").value = profil.nom;
        $("iaUrl").value = profil.base_url;
        $("iaModele").value = profil.modele;
        $("iaCle").value = "";
        $("iaCle").placeholder = `${profil.cle_masquee || "clé locale"} — vide = conserver`;
        $("iaSupprimerCle").checked = false;
        $("iaEnregistrer").textContent = "Enregistrer les modifications";
        $("iaNom").focus();
      });
      const remove = document.createElement("button");
      remove.type = "button"; remove.className = "ia-small-btn danger"; remove.textContent = "Supprimer";
      remove.addEventListener("click", () => deleteIaProfile(profil));
      actions.append(edit, remove);
      row.append(info, actions);
      list.appendChild(row);
    });
  }

  function nouveauProfilIa() {
    $("iaProfileId").value = "";
    $("iaNom").value = "";
    $("iaUrl").value = "";
    $("iaModele").value = "";
    $("iaCle").value = "";
    $("iaCle").placeholder = "clé distante — vide pour Ollama local";
    $("iaSupprimerCle").checked = false;
    $("iaEnregistrer").textContent = "Ajouter le provider";
    setIaStatut("Nouveau profil IA.");
    $("iaNom").focus();
  }

  async function setActiveIaProfile(id) {
    try {
      const response = await fetch(`/api/ia/profils/${id}/activer`, { method: "POST" });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.detail || "activation impossible");
      activeIaProfile = id;
      renderIaProfiles();
      const profile = iaProfiles.find((p) => p.id === id);
      setIaStatut(`Provider actif : ${profile?.nom || id}`, "saved");
      notify(`Provider IA actif : ${profile?.nom || id}`);
    } catch (error) { setIaStatut(error.message, "dirty"); }
  }

  async function deleteIaProfile(profile) {
    if (!window.confirm(`Supprimer le provider « ${profile.nom} » ? Sa clé sera retirée des réglages locaux.`)) return;
    try {
      const response = await fetch(`/api/ia/profils/${profile.id}`, { method: "DELETE" });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.detail || "suppression impossible");
      await loadIaConfig();
      if ($("iaProfileId").value === profile.id) nouveauProfilIa();
      setIaStatut("Provider supprimé.", "saved");
    } catch (error) { setIaStatut(error.message, "dirty"); }
  }

  async function saveIaConfig() {
    const corps = { nom: $("iaNom").value.trim(), base_url: $("iaUrl").value.trim(), modele: $("iaModele").value.trim() };
    const cle = $("iaCle").value.trim();
    if (cle) corps.cle = cle;
    if ($("iaSupprimerCle").checked) corps.supprimer_cle = true;
    setIaStatut("Enregistrement…");
    $("iaEnregistrer").disabled = true;
    try {
      const profileId = $("iaProfileId").value;
      const response = await fetch(profileId ? `/api/ia/profils/${profileId}` : "/api/ia/profils", {
        method: profileId ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(corps),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.detail || "enregistrement impossible");
      $("iaCle").value = "";
      $("iaSupprimerCle").checked = false;
      await loadIaConfig();
      nouveauProfilIa();
      setIaStatut("Provider enregistré. Active-le pour les prochaines analyses.", "saved");
      notify("Provider IA enregistré.");
    } catch (error) {
      setIaStatut(error.message, "dirty");
    } finally {
      $("iaEnregistrer").disabled = false;
    }
  }

  async function testIa() {
    $("iaTester").disabled = true;
    setIaStatut("Test de la connexion…");
    try {
      const response = await fetch("/api/ia/tester", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ profil_id: activeIaProfile }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.detail || "test impossible");
      setIaStatut(`Connexion OK (« ${payload.reponse} »).`, "saved");
    } catch (error) {
      setIaStatut(error.message, "dirty");
    } finally {
      $("iaTester").disabled = false;
    }
  }

  /* ---------------------- Analyse IA d'un livre ---------------------- */
  let analyseTimer = null;

  function surveillerAnalyses() {
    if (analyseTimer) return;
    analyseTimer = setInterval(async () => {
      if (!books.some((b) => b.analyse?.etat === "en_cours")) {
        clearInterval(analyseTimer);
        analyseTimer = null;
        return;
      }
      await refreshBooks();
    }, 3000);
  }

  async function analyzeBook(book, options = {}) {
    if (shuttingDown) return;
    const corps = {};
    if (options.chapitre) corps.chapitre = options.chapitre;
    if (options.forcer) corps.forcer = true;
    try {
      const response = await fetch(`/api/livres/${book.id}/analyser`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(corps),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.detail || "lancement impossible");
      const cibles = corps.chapitre
        ? [corps.chapitre]
        : book.chapitres.map((c) => c.num);
      cibles.forEach((num) => {
        const ancienne = `${book.id}:${num}`;
        chapterTexts.delete(ancienne);
        chapterDrafts.delete(ancienne);
      });
      notify(`Analyse IA lancée sur « ${book.titre} » — progression sur la carte.`);
      await refreshBooks();
      surveillerAnalyses();
    } catch (error) {
      notify(`Analyse impossible : ${error.message}`, "error");
    }
  }

  /* Tout automatiser : analyse IA si besoin → découpe phrase par phrase →
     attribution automatique des voix (genre des personnages d'abord). */
  async function automatiserLivre(book, options = {}) {
    if (shuttingDown) return;
    const corps = {};
    if (options.chapitre) corps.chapitre = options.chapitre;
    try {
      const response = await fetch(`/api/livres/${book.id}/automatiser`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(corps),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.detail || "automatisation impossible");
      const cibles = corps.chapitre ? [corps.chapitre] : book.chapitres.map((c) => c.num);
      cibles.forEach((num) => {
        chapterTexts.delete(`${book.id}:${num}`);
        chapterDrafts.delete(`${book.id}:${num}`);
      });
      notify(corps.chapitre
        ? `Automatisation du chapitre ${corps.chapitre} lancée : analyse → phrases → voix.`
        : `Automatisation de « ${book.titre} » lancée : analyse → phrases → voix.`);
      await refreshBooks();
      surveillerAnalyses();
    } catch (error) {
      notify(`Automatisation impossible : ${error.message}`, "error");
    }
  }

  function boutonAutomatiser(book, chapitre = null) {
    const bouton = document.createElement("button");
    bouton.className = "pill-light automatiser-btn";
    bouton.type = "button";
    bouton.innerHTML = `${ICON_SPARK} ${chapitre ? "Tout automatiser ce chapitre" : "Tout automatiser"}`;
    bouton.title = "Analyse IA si besoin → découpe phrase par phrase → attribution automatique des voix " +
                   "(féminine/masculine) ; tes associations manuelles sont conservées";
    bouton.disabled = book.analyse?.etat === "en_cours";
    bouton.addEventListener("click", () => {
      const portee = chapitre ? `le chapitre ${chapitre}` : `tout « ${book.titre} »`;
      if (window.confirm(`Tout automatiser sur ${portee} ?\n\nAnalyse IA si nécessaire → découpe phrase par phrase → attribution automatique des voix.`)) {
        automatiserLivre(book, { chapitre });
      }
    });
    return bouton;
  }

  /* Découpe phrase par phrase : partagé par l'éditeur et l'étape ② du chapitre. */
  async function redecouperChapitre(book, num, bouton, statut = null) {
    if (!window.confirm("Redécouper ce chapitre phrase par phrase ? Les audios déjà générés de ce chapitre seront invalidés.")) return;
    bouton.disabled = true;
    try {
      const response = await fetch(`/api/livres/${book.id}/chapitre/${num}/reedecouper`, { method: "POST" });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.detail || "redécoupage impossible");
      for (let n = 1; n <= book.chapitres.length; n += 1) {
        chapterTexts.delete(`${book.id}:${n}`);
        chapterDrafts.delete(`${book.id}:${n}`);
      }
      notify("Chapitre redécoupé phrase par phrase — le rythme de lecture s'améliore.");
      if (statut) {
        statut.textContent = "Chapitre redécoupé phrase par phrase.";
        statut.className = "chapter-status saved";
      }
      await refreshBooks();
    } catch (error) {
      if (statut) {
        statut.textContent = error.message;
        statut.className = "chapter-status dirty";
      }
      notify(`Redécoupage impossible : ${error.message}`, "error");
    } finally {
      bouton.disabled = false;
    }
  }

  function castChips(book, limit = 0) {
    const div = document.createElement("div");
    div.className = "cast-chips";
    const cast = limit ? book.cast.slice(0, limit) : book.cast;
    cast.forEach((voice) => {
      const chip = document.createElement("span");
      chip.className = `cast-chip ${voice.genre}`;
      const symbole = voice.genre === "homme" ? "♂" : voice.genre === "femme" ? "♀" : "·";
      chip.title = `${voice.nom} — ${voice.role === "narrateur" ? "narration" : "personnage"}` +
                   `${voice.description ? ` · ${voice.description}` : ""} · ${voice.importance}`;
      const icone = document.createElement("i");
      icone.textContent = symbole;
      icone.setAttribute("aria-hidden", "true");
      chip.append(icone, document.createTextNode(voice.nom));
      div.appendChild(chip);
    });
    if (limit && book.cast.length > limit) {
      const reste = document.createElement("span");
      reste.className = "cast-chip indetermine";
      reste.textContent = `+${book.cast.length - limit}`;
      div.appendChild(reste);
    }
    return div;
  }

  function analyseZone(book) {
    const zone = document.createElement("div");
    const analyse = book.analyse || {};
    const faites = book.chapitres.filter((c) => c.analyse === "faite").length;
    const total = book.chapitres.length;
    if (analyse.etat === "en_cours") {
      const barre = document.createElement("div");
      barre.className = "analyse-barre";
      const remplissage = document.createElement("i");
      const cible = analyse.total || 1;
      const pourcentage = Math.min(100, Math.round(((analyse.courant || 0) / cible) * 100));
      remplissage.style.width = `${pourcentage}%`;
      barre.appendChild(remplissage);
      const texte = document.createElement("div");
      texte.className = "chapter-stats";
      texte.textContent = (analyse.phase || "Analyse IA en cours") + ` · ${pourcentage} %` +
                          (analyse.tokens ? ` · ${analyse.tokens.toLocaleString("fr-FR")} tokens` : "");
      zone.append(texte, barre);
    } else if (analyse.etat === "interrompue") {
      const message = document.createElement("div");
      message.className = "analyse-interrompue";
      const pourcentage = total ? Math.round((faites / total) * 100) : 0;
      message.textContent = `Analyse interrompue (studio arrêté) · ${faites}/${total} chapitres · ${pourcentage} % — ` +
                            "« Continuer l'analyse » reprend où elle s'était arrêtée.";
      zone.appendChild(message);
    } else if (analyse.etat === "erreur") {
      const erreur = document.createElement("div");
      erreur.className = "analyse-erreur";
      erreur.textContent = `Analyse interrompue : ${analyse.erreur || "erreur inconnue"}`;
      zone.appendChild(erreur);
      // panne la plus fréquente : le compte du service IA est à sec. On dit
      // clairement ce qui est payant et comment continuer SANS clé.
      const message = String(analyse.erreur || "");
      if (/token|quota|cr[eé]dit|402|429|insufficient|balance/i.test(message)) {
        const aide = document.createElement("div");
        aide.className = "analyse-erreur";
        aide.style.cssText = "margin-top:6px;color:var(--ink-2)";
        aide.innerHTML = "L’analyse des rôles est la <b>seule étape qui consomme des tokens</b> (service IA externe). " +
          "Le découpage, l’attribution automatique des voix et la génération audio sont <b>locaux et gratuits</b>. " +
          "Pour continuer : utilise une <b>IA locale sans clé</b> (Réglages → Providers IA → Ollama/LM Studio) " +
          "ou <b>attribue les voix à la main</b> (étape 3) — les chapitres déjà analysés restent utilisables.";
        zone.appendChild(aide);
      }
    } else if (analyse.etat === "faite") {
      const fait = document.createElement("div");
      fait.className = "chapter-stats";
      const tokens = book.tokens_ia || analyse.tokens;
      fait.textContent = `${book.cast.length} voix · ${faites}/${total} chapitres analysés` +
                         (tokens ? ` · ${tokens.toLocaleString("fr-FR")} tokens` : "");
      zone.appendChild(fait);
    }
    return zone;
  }

  function renameBook(book, titleEl) {
    if (titleEl.querySelector("input")) return;
    const input = document.createElement("input");
    input.type = "text";
    input.className = "rename-input";
    input.value = book.titre;
    input.setAttribute("aria-label", "Nouveau titre du livre");
    titleEl.textContent = "";
    titleEl.appendChild(input);
    input.focus();
    input.select();
    let closed = false;
    const done = (save) => {
      if (closed) return;
      closed = true;
      const value = input.value.trim();
      if (!save || !value || value === book.titre) { renderBooks(); return; }
      fetch(`/api/livres/${book.id}/renommer`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ titre: value.slice(0, 160) }),
      })
        .then(async (response) => {
          if (!response.ok) throw new Error((await response.json()).detail || "renommage impossible");
          notify("Livre renommé");
          refreshBooks();
        })
        .catch((error) => { notify(`Renommage impossible : ${error.message}`, "error"); renderBooks(); });
    };
    input.addEventListener("keydown", (event) => {
      event.stopPropagation();
      if (event.key === "Enter") done(true);
      else if (event.key === "Escape") done(false);
    });
    input.addEventListener("blur", () => done(true));
  }

  function renderBooks() {
    recolteEditeurs();
    chapterPainters.clear();
    document.body.classList.toggle("book-focus", vueActive === "books" && Boolean(books.find((b) => b.id === pageLivre)));
    const list = $("bookList");
    list.textContent = "";
    books.forEach((book) => {
      // une analyse qui vient de se terminer : les textes servis ont changé (tags)
      if (book.analyse?.etat === "faite" && !analysesVues.has(book.id)) {
        const silencieux = premierRenduLivres;   // au chargement : pas de toast rétroactif
        analysesVues.add(book.id);
        book.chapitres.forEach((c) => {
          chapterTexts.delete(`${book.id}:${c.num}`);
          chapterDrafts.delete(`${book.id}:${c.num}`);
        });
        if (!silencieux) {
          const faites = book.chapitres.filter((c) => c.analyse === "faite").length;
          const tokens = book.tokens_ia || book.analyse?.tokens;
          const attribution = book.analyse?.attribution_auto;
          const voixAuto = attribution
            ? ` · ${attribution.attribues} voix attribuée${attribution.attribues > 1 ? "s" : ""} automatiquement` +
              (attribution.reutilisations ? ` (${attribution.reutilisations} réutilisée${attribution.reutilisations > 1 ? "s" : ""})` : "")
            : "";
          notify(`Analyse terminée : ${faites}/${book.chapitres.length} chapitres · ` +
                 `${book.cast.length} voix${tokens ? ` · ${tokens.toLocaleString("fr-FR")} tokens` : ""}${voixAuto}`);
        }
      }
    });
    const page = books.find((b) => b.id === pageLivre);
    if (pageLivre && !page && books.length) pageLivre = null;   // lien direct mort : retour à la liste
    if (page) {
      list.appendChild(renderBookPage(page));
      $("bookDrop").hidden = true;
      if (vueActive === "books") document.querySelector(".breadcrumbs strong").textContent = `Livres / ${page.titre}`;
    } else {
      books.forEach((book) => list.appendChild(bookCard(book)));
      $("bookDrop").hidden = false;
      if (vueActive === "books") document.querySelector(".breadcrumbs strong").textContent = "Livres";
    }
    if (books.some((b) => b.analyse?.etat === "en_cours")) surveillerAnalyses();
    premierRenduLivres = false;
  }

  /* Ramasse les éditeurs ouverts avant un re-rendu : rien ne se perd. */
  function recolteEditeurs() {
    document.querySelectorAll(".chapter-edit").forEach((edit) => {
      const cle = edit.dataset.chapter;
      const textarea = edit.querySelector("textarea");
      const input = edit.querySelector(".chapter-title-input");
      if (!textarea || !input) return;
      const draft = chapterDrafts.get(cle) || {};
      draft.texte = textarea.value;
      draft.titre = input.value;
      const served = chapterTexts.get(cle);
      draft.dirty = served != null && (textarea.value !== served || input.value !== edit.dataset.titre);
      draft.savedAt = draft.dirty ? null : draft.savedAt;
      chapterDrafts.set(cle, draft);
    });
  }

  function bookCard(book) {
    const card = document.createElement("article");
    card.className = "book-card";
    card.tabIndex = 0;
    card.setAttribute("role", "button");
    card.setAttribute("aria-label", `Ouvrir « ${book.titre} »`);

    const cover = document.createElement("img");
    cover.className = "book-cover";
    cover.src = `/api/livres/${book.id}/couverture`;
    cover.alt = "";
    cover.addEventListener("error", () => cover.remove());

    const info = document.createElement("div");
    info.className = "book-info";
    const title = document.createElement("div");
    title.className = "book-title";
    title.textContent = book.titre;
    title.title = book.titre;
    const author = document.createElement("div");
    author.className = "book-author";
    author.textContent = book.auteur || "Auteur inconnu";
    const meta = document.createElement("div");
    meta.className = "book-meta";
    const faites = book.chapitres.filter((c) => c.analyse === "faite").length;
    const date = book.importe ? new Date(book.importe).toLocaleDateString("fr-FR") : "";
    meta.textContent = `${book.chapitres.length} chapitres · ${book.mots.toLocaleString("fr-FR")} mots · ` +
                       `${dureeEstimee(book.mots)} d'audio${date ? ` · ${date}` : ""}`;
    info.append(title, author, meta);
    if (book.cast?.length) info.append(castChips(book, 8));
    info.appendChild(analyseZone(book));

    const actions = document.createElement("div");
    actions.className = "book-actions";
    actions.append(boutonAnalyse(book), boutonSuppression(book));

    card.append(cover, info, actions);
    const ouvrir = () => ouvrirPageLivre(book.id);
    card.addEventListener("click", ouvrir);
    card.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") { event.preventDefault(); ouvrir(); }
    });
    return card;
  }

  function ouvrirPageLivre(id) {
    pageLivre = id;
    const book = books.find((b) => b.id === id);
    chapitreOuvert = book?.chapitres?.[0]?.num ?? null;
    if (vueActive !== "books") appliquerVue("books");
    renderBooks();
    if (chapitreOuvert != null && book) loadChapter(book, chapitreOuvert);
  }

  function gardePropre(book) {
    if (chapitreOuvert == null) return true;
    const cle = `${book.id}:${chapitreOuvert}`;
    if (chapterDrafts.get(cle)?.dirty &&
        !window.confirm("Des modifications ne sont pas enregistrées. Continuer quand même ?")) return false;
    return true;
  }

  function boutonAnalyse(book) {
    const analyse = book.analyse || {};
    const restants = book.chapitres.filter((c) => c.analyse !== "faite").length;
    const analyseBtn = document.createElement("button");
    analyseBtn.className = "pill-light";
    analyseBtn.type = "button";
    if (analyse.etat === "en_cours") {
      analyseBtn.textContent = "Analyse…";
      analyseBtn.disabled = true;
    } else if (!book.cast?.length) {
      analyseBtn.textContent = "Analyser les voix (IA)";
      analyseBtn.addEventListener("click", () => analyzeBook(book));
    } else if (restants > 0) {
      analyseBtn.textContent = `Continuer l'analyse (${restants} chap.)`;
      analyseBtn.title = analyse.etat === "interrompue"
        ? "L'analyse avait été interrompue : reprise à partir du premier chapitre non analysé"
        : "Analyse les chapitres restants";
      analyseBtn.addEventListener("click", () => analyzeBook(book));
    } else {
      analyseBtn.textContent = "Réanalyser (IA)";
      analyseBtn.title = "Refait la distribution des voix et le tagage complet";
      analyseBtn.addEventListener("click", () => {
        if (window.confirm("Refaire toute l'analyse IA du livre (coût API complet) ?")) {
          analyzeBook(book, { forcer: true });
        }
      });
    }
    return analyseBtn;
  }

  function boutonSuppression(book) {
    const del = document.createElement("button");
    del.className = "icon-btn";
    del.type = "button";
    del.setAttribute("aria-label", `Supprimer « ${book.titre} »`);
    del.innerHTML = ICON_TRASH;
    del.addEventListener("click", (event) => {
      event.stopPropagation();
      deleteBook(book);
    });
    return del;
  }

  let voicesLoad = null;
  function voiceAssignments(book) {
    const section = document.createElement("section");
    section.className = "voice-assignment";
    const heading = document.createElement("div");
    heading.className = "voice-assignment-title";
    heading.textContent = "Associer les personnages à la bibliothèque de voix";
    const hint = document.createElement("p");
    hint.className = "chapter-stats";
    hint.textContent = "Ces associations serviront à générer chaque segment avec la bonne voix.";
    section.append(heading, hint);
    if (libraryVoices === null) {
      const pending = document.createElement("div");
      pending.className = "chapter-stats";
      pending.textContent = "Chargement de la bibliothèque de voix…";
      section.appendChild(pending);
      if (!voicesLoad) {
        // clones de la bibliothèque + voix Piper et Phonon téléchargées (chaque
        // locuteur d'une voix multi-locuteurs devient une option)
        voicesLoad = Promise.all([
          fetch("/api/voix").then((r) => r.json()).catch(() => ({ voix: [] })),
          fetch("/api/piper/voix").then((r) => r.json()).catch(() => ({ voix: [] })),
          fetch("/api/phonon/voix").then((r) => r.json()).catch(() => ({ voix: [] })),
        ]).then(([clones, piper, phonon]) => {
          const options = (clones.voix || []).map((v) => ({ valeur: v.id, libelle: v.nom }));
          (piper.voix || []).forEach((v) => {
            const noms = Object.entries(v.locuteur_noms || {});
            if (noms.length > 1) {
              noms.forEach(([nom, id]) => options.push({
                valeur: `piper:${v.id}:${id}`,
                libelle: `${v.nom} — ${nom} · Piper (${v.qualite})`,
              }));
            } else {
              options.push({ valeur: `piper:${v.id}`, libelle: `${v.nom} · Piper (${v.qualite})` });
            }
          });
          (phonon.voix || []).forEach((v) => {
            options.push({ valeur: `phonon:${v.id}`, libelle: `${v.nom} · Phonon (${v.genre})` });
          });
          piperVoices = piper.voix || [];
          phononVoices = phonon.voix || [];
          libraryVoices = options;
          renderBooks();
        }).finally(() => { voicesLoad = null; });
      }
      return section;
    }
    const form = document.createElement("div");
    form.className = "voice-assignment-list";
    const selects = new Map();
    const curseurs = new Map();
    const marquerModifie = () => {
      status.textContent = "Modifications non enregistrées";
      status.className = "chapter-status dirty";
    };
    book.cast.forEach((role) => {
      const genre = genreVoix(book.cast || [], role.id);
      const row = document.createElement("div");
      row.className = `voice-assign-card ${genre}`;
      const tete = document.createElement("div");
      tete.className = "voice-assign-head";
      const name = document.createElement("strong");
      name.className = "voice-assign-name";
      const symboleGenre = genre === "homme" ? "♂" : genre === "femme" ? "♀" : "·";
      name.textContent = `${symboleGenre} ${role.nom}`;
      const puce = document.createElement("span");
      puce.className = `voice-assign-role ${genre}`;
      puce.textContent = role.role === "narrateur" ? "narrateur" : (role.importance || "personnage");
      tete.append(name, puce);
      const select = document.createElement("select");
      select.className = "voice-assign-select";
      select.setAttribute("aria-label", `Voix de bibliothèque pour ${role.nom}`);
      const empty = document.createElement("option");
      empty.value = "";
      empty.textContent = "Choisir une voix…";
      select.appendChild(empty);
      libraryVoices.forEach((voice) => {
        const option = document.createElement("option");
        option.value = voice.valeur;
        option.textContent = voice.libelle;
        select.appendChild(option);
      });
      select.value = book.voix_assignees?.[role.id] || "";
      // une voix associée qui n'existe plus (supprimée du cache, ancienne version)
      // ne doit pas disparaître en silence : on la montre comme introuvable.
      if (select.value === "" && book.voix_assignees?.[role.id]) {
        const orpheline = document.createElement("option");
        orpheline.value = book.voix_assignees[role.id];
        orpheline.disabled = true;
        orpheline.textContent = "⚠ Voix introuvable dans la bibliothèque — choisis-en une";
        select.appendChild(orpheline);
        select.value = book.voix_assignees[role.id];
      }
      selects.set(role.id, select);

      // Pitch ♪ et vitesse » de CE rôle : une même voix peut jouer plusieurs
      // personnages — narrateur plus grave (×1,20), protagoniste plus aigu (×0,80).
      const initiaux = reglagesVoix(book, role.id);
      const fabriqueReglage = (min, max, valeur, symbole, aria, titre) => {
        const input = document.createElement("input");
        input.type = "range";
        input.min = String(min);
        input.max = String(max);
        input.step = "0.05";
        input.value = String(valeur);
        input.title = titre;
        input.setAttribute("aria-label", `${aria} de ${role.nom}`);
        const valeurAffichee = document.createElement("span");
        valeurAffichee.className = "voice-reglage-val";
        const majRemplissage = () => {
          input.style.setProperty("--pace-fill", `${((input.value - min) / (max - min)) * 100}%`);
          valeurAffichee.textContent = `×${Number(input.value).toFixed(2)}`;
        };
        majRemplissage();
        input.addEventListener("input", () => { majRemplissage(); marquerModifie(); });
        const etiquette = document.createElement("span");
        etiquette.className = "voice-reglage-label";
        etiquette.textContent = symbole;
        const bloc = document.createElement("span");
        bloc.className = "voice-reglage";
        bloc.append(etiquette, input, valeurAffichee);
        return { input, bloc };
      };
      const pitch = fabriqueReglage(0.7, 1.4,
        Math.min(1.4, Math.max(0.7, facteurPitch(initiaux.tonalite))),
        "♪", "Tonalité",
        "Hauteur de la voix de ce rôle — une même voix devient narrateur grave (×1,20) ou personnage aigu (×0,80) ; au-delà de ±6 demi-tons, la voix devient artificielle");
      const vitesse = fabriqueReglage(0.75, 1.5, initiaux.vitesse,
        "»", "Vitesse", "Débit de parole de ce rôle");
      curseurs.set(role.id, { pitch: pitch.input, vitesse: vitesse.input });
      const boiteReglages = document.createElement("span");
      boiteReglages.className = "voice-reglages";
      boiteReglages.append(pitch.bloc, vitesse.bloc);

      const test = document.createElement("button");
      test.type = "button";
      test.className = "voice-test-btn";
      test.textContent = "▶ Tester";
      test.title = `Écoute ${role.nom} avec la voix choisie et les réglages ci-dessous (enregistrés ou non)`;
      test.disabled = !select.value;
      let ecoute = null;
      select.addEventListener("change", () => {
        test.disabled = !select.value;
        if (ecoute) { ecoute.remove(); ecoute = null; }
      });
      test.addEventListener("click", async () => {
        if (!select.value) return;
        test.disabled = true;
        test.textContent = "…";
        if (ecoute) { ecoute.remove(); ecoute = null; }
        status.textContent = `Voix de ${role.nom} en préparation…`;
        status.className = "chapter-status";
        try {
          const reglagesRole = {
            vitesse: Number(vitesse.input.value),
            tonalite: tonalitePourFacteur(Number(pitch.input.value)),
          };
          const piper = select.value.match(/^piper:([^:]+)(?::(\d+))?$/);
          const phonon = select.value.match(/^phonon:([A-Za-z0-9_-]+)$/);
          const texte = role.role === "narrateur"
            ? "Bonjour. Voici la voix du narrateur de cette histoire."
            : `Bonjour ! ${role.nom} à la parole : voici ma voix dans cette histoire.`;
          const corps = piper
            ? { texte, piper_voix: piper[1], piper_locuteur: piper[2] != null ? Number(piper[2]) : 0, ...reglagesRole }
            : phonon
              ? { texte, phonon_voix: phonon[1], ...reglagesRole }
              : { texte, reference_id: select.value, ...reglagesRole };
          const response = await fetch("/api/generer", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify(corps),
          });
          const payload = await response.json();
          if (!response.ok) throw new Error(payload.detail || "écoute impossible");
          let job;
          for (;;) {
            await new Promise((resolve) => setTimeout(resolve, 1200));
            const stateResponse = await fetch(`/api/job/${payload.job}`);
            job = await stateResponse.json();
            if (!stateResponse.ok) throw new Error(job.detail || "suivi de génération indisponible");
            if (["pret", "erreur"].includes(job.etat)) break;
            status.textContent = `Voix de ${role.nom} · ${job.etat}…`;
          }
          if (job.etat === "erreur") throw new Error(job.erreur || "erreur de synthèse");
          ecoute = document.createElement("audio");
          ecoute.controls = true;
          ecoute.className = "voice-test-audio";
          ecoute.setAttribute("aria-label", `Écoute de la voix de ${role.nom}`);
          ecoute.src = `/api/audio/${encodeURIComponent(job.fichier)}`;
          row.appendChild(ecoute);
          const tempsTest = job.mesures?.synthese != null ? ` · synthèse ${String(job.mesures.synthese).replace(".", ",")} s` : "";
          status.textContent = `Voix de ${role.nom} prête${tempsTest} — Enregistrer pour l'appliquer aux segments.`;
          status.className = "chapter-status saved";
        } catch (error) {
          status.textContent = error.message;
          status.className = "chapter-status dirty";
        } finally {
          test.disabled = !select.value;
          test.textContent = "▶ Tester";
        }
      });
      const bas = document.createElement("div");
      bas.className = "voice-assign-foot";
      bas.append(test, boiteReglages);
      row.append(tete, select, bas);
      form.appendChild(row);
    });
    const save = document.createElement("button");
    save.type = "button";
    save.className = "voice-save-btn";
    save.textContent = "Enregistrer les associations";
    const status = document.createElement("span");
    status.className = "chapter-status";
    save.addEventListener("click", async () => {
      save.disabled = true;
      status.textContent = "Enregistrement…";
      const voix_assignees = Object.fromEntries([...selects].map(([id, select]) => [id, select.value]).filter(([, value]) => value));
      const reglages_voix = {};
      curseurs.forEach((regle, id) => {
        const tonalite = tonalitePourFacteur(Number(regle.pitch.value));
        const vitesseRole = Number(regle.vitesse.value);
        if (Math.abs(tonalite) > 0.01 || Math.abs(vitesseRole - 1) > 0.01) {
          reglages_voix[id] = { tonalite, vitesse: vitesseRole };
        }
      });
      try {
        const response = await fetch(`/api/livres/${book.id}/voix`, {
          method: "PUT", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ voix_assignees, reglages_voix }),
        });
        const payload = await response.json();
        if (!response.ok) {
          const detail = response.status === 404
            ? "Cette API manque sur le serveur actuellement lancé. Redémarre PK Voice Studio pour charger la version récente."
            : (payload.detail || "enregistrement impossible");
          throw new Error(detail);
        }
        book.voix_assignees = payload.voix_assignees;
        book.reglages_voix = payload.reglages_voix || {};
        status.textContent = "Associations et réglages enregistrés";
        status.className = "chapter-status saved";
      } catch (error) {
        status.textContent = error.message;
        status.className = "chapter-status dirty";
      } finally { save.disabled = false; }
    });
    const note = document.createElement("p");
    note.className = "chapter-stats";
    note.textContent = "Une seule voix en stock ? Donne un pitch ♪ et une vitesse » différents à chaque rôle — le narrateur à ×1,20, un protagoniste à ×0,80 — puis « ▶ Tester » pour écouter le résultat avant de générer.";
    section.append(form, note, save, status);
    if (!libraryVoices.length) {
      const empty = document.createElement("p");
      empty.className = "chapter-stats";
      empty.textContent = "Aucune voix disponible — clone une voix dans l’onglet Voix, ou télécharge une voix Piper dans le catalogue.";
      section.appendChild(empty);
    }
    return section;
  }

  function renderBookPage(book) {
    const page = document.createElement("div");
    page.className = "book-page book-focus-layout";

    const toolbar = document.createElement("div");
    toolbar.className = "book-page-toolbar";
    const retour = document.createElement("button");
    retour.className = "pill-light";
    retour.type = "button";
    retour.textContent = "← Tous les livres";
    retour.addEventListener("click", () => {
      if (!gardePropre(book)) return;
      pageLivre = null;
      chapitreOuvert = null;
      history.replaceState(null, "", "#books");
      renderBooks();
    });
    toolbar.append(retour);
    page.appendChild(toolbar);

    const head = document.createElement("div");
    head.className = "bp-head";
    const cover = document.createElement("img");
    cover.className = "book-cover";
    cover.src = `/api/livres/${book.id}/couverture`;
    cover.alt = "";
    cover.addEventListener("error", () => cover.remove());
    const infos = document.createElement("div");
    infos.className = "bp-infos";
    const title = document.createElement("div");
    title.className = "book-title bp-title";
    title.textContent = book.titre;
    title.title = "Double-clic pour renommer";
    title.addEventListener("dblclick", () => renameBook(book, title));
    const author = document.createElement("div");
    author.className = "book-author";
    author.textContent = book.auteur || "Auteur inconnu";
    const meta = document.createElement("div");
    meta.className = "book-meta";
    meta.textContent = `${book.chapitres.length} chapitres · ${book.mots.toLocaleString("fr-FR")} mots · ` +
                       `${dureeEstimee(book.mots)} d'audio`;
    const analysisSummary = analyseZone(book);
    analysisSummary.classList.add("book-analyse-zone");
    infos.append(title, author, meta, analysisSummary);
    if (book.cast?.length) infos.appendChild(castChips(book));
    const actions = document.createElement("div");
    actions.className = "book-actions";
    const exporterLivre = document.createElement("button");
    exporterLivre.className = "pill-light";
    exporterLivre.type = "button";
    exporterLivre.textContent = "Exporter l'audiobook (M4B)";
    exporterLivre.title = "Assemble les chapitres générés en un M4B chapitré — les chapitres sans audio complet sont ignorés";
    const exportStatus = document.createElement("span");
    exportStatus.className = "chapter-status";
    exporterLivre.addEventListener("click", async () => {
      exporterLivre.disabled = true;
      try {
        await fetch(`/api/livres/${book.id}/exporter`, { method: "POST" });
        for (;;) {
          const job = await (await fetch(`/api/livres/${book.id}/export`)).json();
          if (job.etat === "erreur") throw new Error(job.erreur || "export impossible");
          if (job.etat === "pret") {
            const lien = document.createElement("a");
            lien.href = `/api/livres/${book.id}/fichier`;
            lien.textContent = `⤓ Télécharger le M4B (${job.total - job.ignores.length} chapitres)`;
            exportStatus.textContent = job.ignores.length
              ? ` Ignorés sans audio complet : ${job.ignores.map((i) => i.num).join(", ")}.`
              : "";
            actions.querySelectorAll(".chapter-link").forEach((l) => l.remove());
            actions.insertBefore(lien, exportStatus);
            lien.className = "chapter-link";
            notify("Audiobook exporté.");
            break;
          }
          exportStatus.textContent = `Export du chapitre ${job.chapitre}/${job.total}…`;
          await new Promise((resolve) => setTimeout(resolve, 2000));
        }
      } catch (error) {
        exportStatus.textContent = error.message;
        exportStatus.classList.add("dirty");
      } finally {
        exporterLivre.disabled = false;
      }
    });
    actions.append(boutonAutomatiser(book), boutonAnalyse(book), exporterLivre, boutonSuppression(book), exportStatus);
    head.append(cover, infos, actions);
    page.appendChild(head);
    if (book.cast?.length) {
      const castDetails = document.createElement("details");
      castDetails.className = "book-voice-details";
      const summary = document.createElement("summary");
      summary.textContent = `Voix et attribution · ${book.cast.length} rôles`;
      castDetails.append(summary, voiceAssignments(book));
      page.appendChild(castDetails);
    }

    const liste = document.createElement("div");
    liste.className = "bp-chapters";
    const entete = document.createElement("div");
    entete.className = "bp-chapters-head";
    const titreListe = document.createElement("strong");
    titreListe.textContent = "Chapitres";
    const faites = book.chapitres.filter((c) => c.analyse === "faite").length;
    const compte = document.createElement("span");
    compte.className = "chapter-stats";
    compte.textContent = faites
      ? `${faites}/${book.chapitres.length} analysés · ${book.cast?.length || 0} voix`
      : "aucun chapitre analysé — ouvre un chapitre ou lance l'analyse du livre";
    entete.append(titreListe, compte);
    liste.appendChild(entete);
    book.chapitres.forEach((chapter) => liste.appendChild(chapterRow(book, chapter)));
    liste.setAttribute("aria-label", "Liste des chapitres");
    const chapter = book.chapitres.find((c) => c.num === chapitreOuvert);
    const workspace = document.createElement("div");
    workspace.className = "book-workspace";
    workspace.appendChild(liste);
    const reader = document.createElement("div");
    reader.className = "book-reader";
    if (chapter) reader.appendChild(chapterPanel(book, chapter));
    else {
      const empty = document.createElement("div");
      empty.className = "book-reader-empty";
      empty.textContent = "Choisis un chapitre dans la liste pour afficher sa lecture et son statut.";
      reader.appendChild(empty);
    }
    workspace.appendChild(reader);
    page.appendChild(workspace);
    return page;
  }

  function chapterRow(book, chapter) {
    const row = document.createElement("div");
    row.className = `chapter-row${chapitreOuvert === chapter.num ? " actif" : ""}`;
    row.dataset.chapterNum = String(chapter.num);
    row.tabIndex = 0;
    row.setAttribute("role", "button");
    row.setAttribute("aria-expanded", String(chapitreOuvert === chapter.num));

    const num = document.createElement("span");
    num.className = "chapter-num";
    num.textContent = String(chapter.num).padStart(2, "0");
    const titre = document.createElement("span");
    titre.className = "chapter-title";
    titre.textContent = chapter.titre;
    const etat = document.createElement("span");
    if (chapter.analyse === "faite") {
      const totalSegments = chapter.segments || 0;
      const audioReady = chapter.audio_generes ?? Object.keys(chapter.audio_segments || {}).length;
      etat.className = "chapter-etat fait chapter-state-stack";
      etat.textContent = `✓ ${chapter.voix?.length || 0} voix · ${totalSegments} phrases\n${audioReady}/${totalSegments} audio`;
      etat.title = `Analyse terminée · ${chapter.voix?.length || 0} voix · ${totalSegments} segments détectés · ${audioReady} segments générés`;
    } else if (book.analyse?.etat === "en_cours") {
      etat.className = "chapter-etat attente";
      etat.textContent = "en file…";
    } else {
      etat.className = "chapter-etat";
      etat.textContent = "à analyser";
      etat.title = "Pas encore analysé";
    }
    const mots = document.createElement("span");
    mots.className = "chapter-words";
    mots.textContent = `${chapter.mots.toLocaleString("fr-FR")} mots · ${dureeEstimee(chapter.mots)}`;

    const analyseIa = document.createElement("button");
    analyseIa.className = "icon-btn chapter-ia";
    analyseIa.type = "button";
    analyseIa.innerHTML = ICON_SPARK;
    const dejaFait = chapter.analyse === "faite";
    analyseIa.title = dejaFait
      ? "Réanalyser ce chapitre avec l'IA (les voix actuelles sont conservées)"
      : "Analyser ce chapitre avec l'IA : attribution des voix ligne par ligne";
    analyseIa.setAttribute("aria-label", analyseIa.title);
    analyseIa.disabled = book.analyse?.etat === "en_cours";
    analyseIa.addEventListener("click", (event) => {
      event.stopPropagation();
      analyzeBook(book, { chapitre: chapter.num, forcer: dejaFait });
    });

    const side = document.createElement("div");
    side.className = "chapter-list-row-side";
    side.append(etat, analyseIa);
    row.append(num, titre, side);
    const ouvrir = () => {
      if (chapitreOuvert === chapter.num) return;
      if (!gardePropre(book)) return;
      chapitreOuvert = chapter.num;
      renderBooks();
      loadChapter(book, chapter.num);
    };
    row.addEventListener("click", ouvrir);
    row.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") { event.preventDefault(); ouvrir(); }
    });
    return row;
  }

  function chapterPanel(book, chapter) {
    const cle = `${book.id}:${chapter.num}`;
    const analyseFait = chapter.analyse === "faite";
    const mode = analyseFait ? (modesChapitre.get(cle) || "compare") : "editer";
    modesChapitre.set(cle, mode);

    const panel = document.createElement("section");
    panel.className = "chapter-panel";

    const head = document.createElement("div");
    head.className = "cp-head";
    const titre = document.createElement("h3");
    titre.className = "cp-title";
    titre.textContent = `${String(chapter.num).padStart(2, "0")} · ${chapter.titre}`;
    const modes = document.createElement("div");
    modes.className = "cp-modes";
    if (analyseFait) {
      modes.append(boutonMode(cle, "compare", "Comparer"), boutonMode(cle, "colore", "Coloré"), boutonMode(cle, "brut", "Texte brut"));
    }
    modes.append(boutonMode(cle, "editer", "Éditer"));
    head.append(titre, modes);

    const corps = document.createElement("div");
    corps.className = "cp-corps";
    if (mode === "editer") {
      corps.appendChild(modeEditeur(book, chapter, cle));
    } else {
      const texte = chapterTexts.get(cle);
      if (texte == null) {
        const vide = document.createElement("div");
        vide.className = "take-empty";
        vide.textContent = "Chargement du chapitre…";
        corps.appendChild(vide);
      } else if (mode === "compare") {
        corps.appendChild(vueComparee(book, chapter, chapterSources.get(cle) ?? texte, texte));
      } else if (mode === "colore") {
        corps.appendChild(vueColoree(book, texte));
      } else {
        const pre = document.createElement("div");
        pre.className = "cl-brut";
        pre.textContent = texte.replace(/^(?:\/\/\/\s*[a-zA-Z0-9_-]+\s+|\[[a-zA-Z0-9_-]+\]\s*)/gm, "");
        corps.appendChild(pre);
      }
    }

    const actions = document.createElement("div");
    actions.className = "cp-actions";
    const actionsTitre = document.createElement("div");
    actionsTitre.className = "cp-actions-title";
    actionsTitre.textContent = "Étapes du chapitre";
    actions.appendChild(actionsTitre);
    const lignesSegments = () => [...panel.querySelectorAll(".cl-structured .cl-segment-row")];
    const fichierDe = (ligne) => segmentFichier(book, chapter.num, Number(ligne.dataset.segmentIndex),
      ligne.querySelector(".cl-text")?.textContent || "", book.voix_assignees?.[ligne.dataset.speaker] || "",
      reglagesVoix(book, ligne.dataset.speaker));
    const statutEtape = (texte = "") => {
      const span = document.createElement("span");
      span.className = "chapter-status";
      span.textContent = texte;
      return span;
    };
    const boiteEtape = (...elements) => {
      const boite = document.createElement("span");
      boite.className = "cp-step-tools";
      elements.filter(Boolean).forEach((element) => boite.appendChild(element));
      return boite;
    };
    const ligneEtape = (numero, titre, boite, { local = true } = {}) => {
      const ligne = document.createElement("div");
      ligne.className = "cp-step";
      const pastille = document.createElement("span");
      pastille.className = "cp-step-num";
      pastille.textContent = String(numero);
      const nom = document.createElement("span");
      nom.className = "cp-step-name";
      nom.textContent = titre;
      const badge = document.createElement("span");
      badge.className = `cp-step-badge ${local ? "local" : "cle"}`;
      badge.textContent = local ? "local · gratuit" : "clé IA";
      badge.title = local
        ? "Tourne sur ce Mac, sans clé ni tokens"
        : "Nécessite une clé IA dans Réglages (ou une IA locale Ollama, sans clé) — consomme des tokens";
      const nomBoite = document.createElement("span");
      nomBoite.className = "cp-step-title";
      nomBoite.append(nom, badge);
      ligne.append(pastille, nomBoite, boite);
      return ligne;
    };
    let boutonEcoute = null;
    let boutonExport = null;
    let boiteExportOutils = null;
    const noteEtape = (texte) => {
      const note = document.createElement("span");
      note.className = "cp-step-note";
      note.textContent = texte;
      return note;
    };
    const noteEcoute = noteEtape("dès que le chapitre est généré en entier");
    const noteExport = noteEtape("après une génération complète");
    const compteur = document.createElement("span");
    compteur.className = "cp-step-count";
    const majCompteur = () => {
      const info = book.chapitres.find((c) => c.num === chapter.num) || {};
      const total = Number(info.segments) || 0;
      const faits = Number(info.audio_generes) || 0;
      compteur.textContent = total ? `${faits} / ${total} segments générés` : "";
      const complet = total > 0 && faits >= total;
      if (boutonEcoute) boutonEcoute.disabled = !complet;
      if (boutonExport) boutonExport.disabled = !complet;
      [noteEcoute, noteExport].forEach((note) => { if (note) note.hidden = complet; });
    };

    // ① Découpage en phrases : local, à faire avant toute génération.
    const decoupeStatut = statutEtape();
    const decouper = document.createElement("button");
    decouper.className = "pill-light";
    decouper.type = "button";
    decouper.textContent = "Redécouper en phrases";
    decouper.title = "Coupe le texte phrase par phrase, sur ce Mac — les audios déjà créés du chapitre seront invalidés";
    decouper.addEventListener("click", () => redecouperChapitre(book, chapter.num, decouper, decoupeStatut));
    actions.appendChild(ligneEtape(1, "Découper en phrases", boiteEtape(decouper, decoupeStatut), { local: true }));

    // ② Analyse des rôles : seule étape qui peut consommer des tokens.
    const analyseStatut = statutEtape();
    const relance = document.createElement("button");
    relance.className = "pill-light";
    relance.type = "button";
    relance.innerHTML = `${ICON_SPARK} ${analyseFait ? "Réanalyser ce chapitre" : "Analyser ce chapitre"}`;
    relance.title = analyseFait
      ? "Réattribue les voix de ce chapitre (la distribution du livre est conservée)"
      : "Attribue les voix ligne par ligne via l'IA";
    relance.disabled = book.analyse?.etat === "en_cours";
    relance.addEventListener("click", () => analyzeBook(book, { chapitre: chapter.num, forcer: analyseFait }));
    const reglagesBtn = document.createElement("button");
    reglagesBtn.className = "pill-light";
    reglagesBtn.type = "button";
    reglagesBtn.textContent = "♪ Pitch & vitesse";
    reglagesBtn.title = "Ouvre les associations de voix du livre : chaque rôle a son pitch et sa vitesse — une même voix peut jouer plusieurs personnages (narrateur ×1,20, protagoniste ×0,80)";
    reglagesBtn.addEventListener("click", () => {
      const details = document.querySelector(".book-voice-details");
      if (!details) return;
      details.open = true;
      details.scrollIntoView({ behavior: "smooth", block: "start" });
    });
    const boiteAnalyse = boiteEtape(relance);
    if (analyseFait) {
      const verifier = document.createElement("button");
      verifier.className = "pill-light";
      verifier.type = "button";
      verifier.textContent = "Vérifier l'attribution (local)";
      verifier.title = "Laya, un petit modèle local : signale les segments « narrateur » qui ressemblent à du dialogue — sans consommer de tokens";
      const verifierStatus = statutEtape();
      verifier.addEventListener("click", async () => {
        verifier.disabled = true;
        try {
          let etatLaya = await (await fetch("/api/laya/etat")).json();
          if (!etatLaya.installe) throw new Error("Laya n'est pas installé : .venv/bin/python -m pip install laya");
          if (!etatLaya.pret) {
            if (!etatLaya.chargement) await fetch("/api/laya/charger", { method: "POST" });
            verifierStatus.textContent = "Chargement de Laya — une seule fois (~800 Mo au premier lancement)…";
            while (!(etatLaya = await (await fetch("/api/laya/etat")).json()).pret) {
              if (etatLaya.erreur) throw new Error(etatLaya.erreur);
              await new Promise((resolve) => setTimeout(resolve, 2000));
            }
          }
          verifierStatus.textContent = "Vérification des attributions en local…";
          const response = await fetch(`/api/livres/${book.id}/chapitre/${chapter.num}/verifier`, { method: "POST" });
          const payload = await response.json();
          if (!response.ok) throw new Error(payload.detail || "vérification impossible");
          panel.querySelectorAll(".cl-segment-row.suspect").forEach((row) => {
            row.classList.remove("suspect");
            row.querySelector(".cl-suspect-note")?.remove();
          });
          payload.segments.forEach((segment) => {
            if (!segment.dialogue) return;
            const row = panel.querySelector(`.cl-segment-row[data-segment-index="${segment.num}"]`);
            if (!row) return;
            row.classList.add("suspect");
            const note = document.createElement("span");
            note.className = "cl-suspect-note";
            note.textContent = `dialogue probable · ${(segment.probabilite * 100).toFixed(0)} %`;
            note.title = "Laya détecte des paroles prononcées sur un segment attribué au narrateur — à relire";
            row.querySelector(".cl-segment-head")?.appendChild(note);
          });
          verifierStatus.className = "chapter-status";
          verifierStatus.textContent = payload.suspects
            ? `${payload.suspects} dialogue(s) probable(s) attribué(s) au narrateur — relis les lignes surlignées.`
            : `Aucun dialogue attribué au narrateur sur ${payload.total} segments.`;
        } catch (error) {
          verifierStatus.textContent = error.message;
          verifierStatus.className = "chapter-status dirty";
        } finally {
          verifier.disabled = false;
        }
      });
      boiteAnalyse.append(verifier, verifierStatus);
    }
    boiteAnalyse.append(analyseStatut);
    actions.appendChild(ligneEtape(2, "Analyser les rôles", boiteAnalyse, { local: false }));

    // ③ Attribution des voix : locale et gratuite — auto par genre ou à la main.
    const attributionStatut = statutEtape();
    const auto = document.createElement("button");
    auto.className = "pill-light";
    auto.type = "button";
    auto.textContent = "Attribuer automatiquement";
    auto.title = "Répartit les rôles sur tes voix installées (genre d'abord, puis réutilisation) — aucun token consommé";
    auto.disabled = !book.cast?.length;
    auto.addEventListener("click", async () => {
      auto.disabled = true;
      attributionStatut.className = "chapter-status";
      attributionStatut.textContent = "Attribution en local…";
      try {
        const reponse = await fetch(`/api/livres/${book.id}/attribuer`, { method: "POST" });
        const payload = await reponse.json();
        if (!reponse.ok) throw new Error(payload.detail || "attribution impossible");
        attributionStatut.className = "chapter-status saved";
        attributionStatut.textContent = `${payload.attribues} rôle(s) attribué(s)` +
          (payload.reutilisations ? ` · ${payload.reutilisations} voix réutilisée(s)` : "") + ".";
        notify("Voix attribuées en local.");
        await refreshBooks();
      } catch (error) {
        attributionStatut.className = "chapter-status dirty";
        attributionStatut.textContent = error.message;
      } finally {
        auto.disabled = false;
      }
    });
    const ouvrirAttribution = document.createElement("button");
    ouvrirAttribution.className = "pill-light";
    ouvrirAttribution.type = "button";
    ouvrirAttribution.textContent = "Choisir les voix à la main";
    ouvrirAttribution.title = "Ouvre les associations du livre : chaque rôle sur une ligne, avec pitch et vitesse";
    ouvrirAttribution.addEventListener("click", () => {
      const details = document.querySelector(".book-voice-details");
      if (!details) return;
      details.open = true;
      details.scrollIntoView({ behavior: "smooth", block: "start" });
    });
    actions.appendChild(ligneEtape(3, "Attribuer les voix", boiteEtape(auto, ouvrirAttribution, reglagesBtn, attributionStatut), { local: true }));


    // ③ Génération audio : un échantillon, puis le chapitre entier.
    const generationStatut = statutEtape();
    const tester = document.createElement("button");
    tester.className = "pill-light";
    tester.type = "button";
    tester.textContent = "Tester sur 20 lignes";
    tester.title = "Génère les 20 premiers segments qui manquent — écoute un échantillon avant de lancer tout le chapitre";
    tester.disabled = !analyseFait;
    const batch = document.createElement("button");
    batch.className = "pill-dark";
    batch.type = "button";
    batch.textContent = "Générer le chapitre";
    batch.title = "Génère tous les segments du chapitre, chacun avec la voix de son rôle — les segments déjà générés sont conservés";
    batch.disabled = !analyseFait;
    const genererLot = async (limite = 0) => {
      const lignes = lignesSegments();
      if (!lignes.length) {
        modesChapitre.set(cle, "compare");
        renderBooks();
        notify("Vue comparaison activée. Relance la génération des segments.");
        return;
      }
      const reste = lignes.filter((ligne) => !fichierDe(ligne));
      if (!reste.length) {
        generationStatut.className = "chapter-status saved";
        generationStatut.textContent = "Tous les segments du chapitre sont déjà générés.";
        majCompteur();
        return;
      }
      const cible = limite ? reste.slice(0, limite) : reste;
      [tester, batch].forEach((bouton) => { bouton.disabled = true; });
      generationStatut.className = "chapter-status";
      for (let i = 0; i < cible.length; i += 1) {
        const ligne = cible[i];
        generationStatut.textContent = `Segment ${i + 1} / ${cible.length}…`;
        await generateSegment(book, chapter.num, Number(ligne.dataset.segmentIndex),
          ligne.querySelector(".cl-text")?.textContent || "", ligne.dataset.speaker,
          ligne.querySelector(".cl-segment-audio"), ligne.querySelector(".cl-segment-audio button"), generationStatut);
        majCompteur();
        if (generationStatut.classList.contains("dirty")) break;
      }
      [tester, batch].forEach((bouton) => { bouton.disabled = false; });
      if (!generationStatut.classList.contains("dirty")) {
        generationStatut.className = "chapter-status saved";
        generationStatut.textContent = limite && cible.length < reste.length
          ? `Échantillon prêt (${cible.length} lignes) — écoute, puis génère le chapitre entier.`
          : "Chapitre généré.";
      }
      majCompteur();
    };
    tester.addEventListener("click", () => genererLot(20));
    batch.addEventListener("click", () => genererLot(0));
    actions.appendChild(ligneEtape(4, "Générer le chapitre", boiteEtape(tester, batch, compteur, generationStatut), { local: true }));

    // ④ Écoute : d'abord au fil de l'eau (sans générer), puis le chapitre généré.
    const ecouteStatut = statutEtape();
    const boutonLecteur = document.createElement("button");
    boutonLecteur.className = "pill-dark";
    boutonLecteur.type = "button";
    boutonLecteur.textContent = "Ouvrir le lecteur";
    boutonLecteur.title = "Plein écran : le chapitre en livre, la voix de chaque rôle, suivi mot à mot, pages et paragraphes";
    boutonLecteur.disabled = !analyseFait;
    boutonLecteur.addEventListener("click", () => ouvrirLecteur(book, chapter.num));
    const boutonDirect = document.createElement("button");
    boutonDirect.className = "pill-dark";
    boutonDirect.type = "button";
    boutonDirect.textContent = "Lire en direct";
    boutonDirect.title = "Lit le chapitre au fil de l'eau avec la voix de chaque rôle — aucune génération, la première phrase arrive dès qu'elle est prête";
    boutonDirect.disabled = !analyseFait;
    boutonDirect.addEventListener("click", () => {
      void lireChapitre(book, chapter.num, lignesSegments(), boutonDirect, ecouteStatut);
    });
    boutonEcoute = document.createElement("button");
    boutonEcoute.className = "pill-light";
    boutonEcoute.type = "button";
    boutonEcoute.textContent = "Écouter le chapitre";
    boutonEcoute.title = "Enchaîne les segments avec une respiration adaptée à la ponctuation — disponible quand le chapitre est généré en entier";
    boutonEcoute.disabled = true;
    boutonEcoute.addEventListener("click", async () => {
      ecouteStatut.className = "chapter-status";
      if (lectureLive) arreterLecture();
      if (chapterPlaybackAudio) {
        chapterPlaybackAudio.pause();
        chapterPlaybackAudio = null;
        boutonEcoute.textContent = "Écouter le chapitre";
        return;
      }
      const segments = lignesSegments().map((ligne) => ({
        text: ligne.querySelector(".cl-text")?.textContent || "",
        fichier: fichierDe(ligne),
      }));
      if (!segments.length || segments.some((segment) => !segment.fichier)) {
        ecouteStatut.textContent = "Génère d'abord tous les segments du chapitre.";
        ecouteStatut.className = "chapter-status dirty";
        return;
      }
      boutonEcoute.textContent = "Arrêter la lecture";
      try {
        for (let i = 0; i < segments.length; i += 1) {
          if (boutonEcoute.textContent !== "Arrêter la lecture") break;
          const audio = new Audio(`/api/audio/${encodeURIComponent(segments[i].fichier)}`);
          chapterPlaybackAudio = audio;
          await new Promise((resolve, reject) => {
            audio.addEventListener("ended", resolve, { once: true });
            audio.addEventListener("pause", resolve, { once: true });
            audio.addEventListener("error", () => reject(new Error("lecture audio impossible")), { once: true });
            audio.play().catch(reject);
          });
          chapterPlaybackAudio = null;
          if (boutonEcoute.textContent !== "Arrêter la lecture") break;
          const pause = /[,;:]$/.test(segments[i].text.trim()) ? 220
            : /[.!?…»”\"]$/.test(segments[i].text.trim()) ? 520 : 300;
          if (i < segments.length - 1) await new Promise((resolve) => setTimeout(resolve, pause));
        }
      } catch (error) {
        ecouteStatut.textContent = error.message;
        ecouteStatut.className = "chapter-status dirty";
      } finally {
        if (chapterPlaybackAudio) chapterPlaybackAudio.pause();
        chapterPlaybackAudio = null;
        boutonEcoute.textContent = "Écouter le chapitre";
      }
    });
    actions.appendChild(ligneEtape(5, "Écouter le chapitre", boiteEtape(boutonLecteur, boutonDirect, boutonEcoute, noteEcoute, ecouteStatut), { local: true }));

    // ⑤ Export : le WAV du chapitre, en dernier.
    const exportStatut = statutEtape();
    boutonExport = document.createElement("button");
    boutonExport.className = "pill-light";
    boutonExport.type = "button";
    boutonExport.textContent = "Exporter le chapitre";
    boutonExport.title = "Concatène les segments générés en un seul WAV, pauses de ponctuation incluses — dernier pas du chapitre";
    boutonExport.disabled = true;
    boutonExport.addEventListener("click", async () => {
      boutonExport.disabled = true;
      exportStatut.className = "chapter-status";
      exportStatut.textContent = "Assemblage du chapitre…";
      try {
        const response = await fetch(`/api/livres/${book.id}/chapitre/${chapter.num}/exporter`, { method: "POST" });
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.detail || "export impossible");
        const lien = document.createElement("a");
        lien.href = `/api/livres/${book.id}/chapitre/${chapter.num}/fichier`;
        lien.className = "chapter-link";
        lien.textContent = `⤓ Télécharger le chapitre (${payload.duree} s)`;
        exportStatut.textContent = "";
        boiteExportOutils?.querySelector(".chapter-link")?.remove();
        boiteExportOutils?.insertBefore(lien, exportStatut);
      } catch (error) {
        exportStatut.textContent = error.message;
        exportStatut.className = "chapter-status dirty";
      } finally {
        boutonExport.disabled = false;
      }
    });
    boiteExportOutils = boiteEtape(boutonExport, noteExport, exportStatut);
    actions.appendChild(ligneEtape(6, "Exporter le chapitre", boiteExportOutils));

    // Raccourci : la même séquence, sans les étapes manuelles.
    const raccourciNote = document.createElement("span");
    raccourciNote.className = "cp-shortcut-note";
    raccourciNote.textContent = "en un clic : analyse → phrases → attribution des voix";
    const raccourci = document.createElement("div");
    raccourci.className = "cp-shortcut";
    raccourci.append(boutonAutomatiser(book, chapter.num), raccourciNote);
    actions.appendChild(raccourci);

    majCompteur();

    chapterPainters.set(cle, () => renderBooks());
    panel.append(head, corps, actions);
    return panel;
  }

  function boutonMode(cle, mode, label) {
    const bouton = document.createElement("button");
    bouton.type = "button";
    bouton.className = `mode-btn${modesChapitre.get(cle) === mode ? " actif" : ""}`;
    bouton.textContent = label;
    if (mode === "compare") bouton.title = "Texte d'origine à gauche, phrases attribuées et colorées à droite";
    if (mode === "colore") bouton.title = "Vue colorée par orateur : narrateur en vert, hommes en bleu, femmes en rose";
    if (mode === "brut") bouton.title = "Le texte sans les préfixes de voix";
    bouton.addEventListener("click", () => {
      if (modesChapitre.get(cle) === mode) return;
      if (chapterDrafts.get(cle)?.dirty &&
          !window.confirm("Des modifications ne sont pas enregistrées. Changer de vue quand même ?")) return;
      modesChapitre.set(cle, mode);
      renderBooks();
    });
    return bouton;
  }

  function genreVoix(cast, id) {
    const voice = cast.find((v) => v.id === id);
    if (id === "narrateur" || id === "narrator" || voice?.role === "narrateur") return "narrateur";
    return voice?.genre || "indetermine";
  }

  function vueColoree(book, texte) {
    const vue = document.createElement("div");
    vue.className = "cl-vue";
    const cast = book.cast || [];
    texte.split("\n").forEach((ligne) => {
      const brut = ligne.trim();
      if (!brut) return;
      const trouve = MARQUEUR_VOIX.exec(brut);
      const id = trouve ? (trouve[1] || trouve[2]).toLowerCase() : "narrateur";
      const reste = trouve ? brut.slice(trouve[0].length) : brut;
      const role = genreVoix(cast, id);
      const row = document.createElement("div");
      row.className = `cl-row ${role}`;
      const chip = document.createElement("span");
      chip.className = `cl-chip ${role}`;
      chip.textContent = nomVoix(book, id);
      chip.title = `voix ${role}`;
      const contenu = document.createElement("span");
      contenu.className = "cl-text";
      contenu.textContent = reste;
      row.append(chip, contenu);
      vue.appendChild(row);
    });
    if (!vue.children.length) {
      const vide = document.createElement("div");
      vide.className = "take-empty";
      vide.textContent = "Chapitre vide.";
      vue.appendChild(vide);
    }
    return vue;
  }

  /* Réglages d'un rôle : tonalité (demi-tons côté serveur) + vitesse. Une
     même voix peut ainsi jouer plusieurs personnages différenciés. */
  function reglagesVoix(book, speakerId) {
    const reglage = book.reglages_voix?.[speakerId] || {};
    const vitesse = Number(reglage.vitesse);
    const tonalite = Number(reglage.tonalite);
    return {
      vitesse: Number.isFinite(vitesse) ? Math.min(1.5, Math.max(0.75, vitesse)) : 1,
      tonalite: Number.isFinite(tonalite) ? Math.min(12, Math.max(-12, tonalite)) : 0,
    };
  }

  const facteurPitch = (tonalite) => 2 ** (tonalite / 12);
  const tonalitePourFacteur = (facteur) => Math.round(12 * Math.log2(facteur) * 100) / 100;
  const resumeReglages = (book, speakerId) => {
    const reglages = reglagesVoix(book, speakerId);
    if (Math.abs(reglages.tonalite) < 0.01 && Math.abs(reglages.vitesse - 1) < 0.01) return "";
    return ` · pitch ×${facteurPitch(reglages.tonalite).toFixed(2)} · vitesse ×${reglages.vitesse.toFixed(2)}`;
  };

  function empreinteSegment(text, voiceId, reglages = null) {
    let hash = 2166136261;
    const suffixe = reglages && (Math.abs(reglages.tonalite) > 0.01 || Math.abs(reglages.vitesse - 1) > 0.01)
      ? `\0${reglages.tonalite.toFixed(2)}|${reglages.vitesse.toFixed(2)}`
      : "";
    for (const char of `${text}\0${voiceId}${suffixe}`) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
    return (hash >>> 0).toString(16).padStart(8, "0");
  }

  function segmentStorageKey(bookId, chapterNum, index, text = "", voiceId = "", reglages = null) {
    return `pkvs-segment:${bookId}:${chapterNum}:${index}:${empreinteSegment(text, voiceId, reglages)}`;
  }

  function segmentFichier(book, chapterNum, index, text = "", voiceId = "", reglages = null) {
    const empreinte = empreinteSegment(text, voiceId, reglages);
    const stored = book.chapitres.find((c) => c.num === chapterNum)?.audio_segments?.[String(index)];
    if (stored?.empreinte === empreinte) return stored.fichier;
    try { return localStorage.getItem(segmentStorageKey(book.id, chapterNum, index, text, voiceId, reglages)); }
    catch (_) { return null; }
  }

  function afficherAudioSegment(book, chapterNum, index, text, speakerId, actions, fichier) {
    actions.replaceChildren();
    if (!fichier) {
      const generate = document.createElement("button");
      generate.type = "button";
      generate.className = "segment-control segment-generate";
      generate.textContent = "Générer";
      generate.title = `Générer l’ID ${index} avec ${nomVoix(book, speakerId)}${resumeReglages(book, speakerId)}`;
      generate.addEventListener("click", () => generateSegment(book, chapterNum, index, text, speakerId, actions, generate));
      actions.appendChild(generate);
      return;
    }
    const player = document.createElement("audio");
    player.controls = true;
    player.preload = "none";
    player.setAttribute("aria-label", `Écouter le segment ${index}`);
    player.src = `/api/audio/${encodeURIComponent(fichier)}`;
    const regenerate = document.createElement("button");
    regenerate.type = "button";
    regenerate.className = "segment-control segment-regenerate";
    regenerate.textContent = "↻ Régénérer";
    regenerate.title = `Créer un nouvel audio pour l’ID ${index} avec ${nomVoix(book, speakerId)}${resumeReglages(book, speakerId)}`;
    regenerate.addEventListener("click", () => generateSegment(book, chapterNum, index, text, speakerId, actions, regenerate));
    actions.append(player, regenerate);
  }

  async function generateSegment(book, chapterNum, index, text, speakerId, actions, button, status = null) {
    if (!actions || !text.trim()) return false;
    const referenceId = book.voix_assignees?.[speakerId];
    if (!referenceId) {
      if (status) { status.textContent = `Aucune voix associée à ${nomVoix(book, speakerId)}.`; status.className = "chapter-status dirty"; }
      else notify(`Associe d'abord une voix à ${nomVoix(book, speakerId)}.`, "error");
      return false;
    }
    if (button) { button.disabled = true; button.textContent = "…"; }
    if (status) { status.textContent = `Préparation du segment ${index}…`; status.className = "chapter-status"; }
    try {
      // le moteur suit la voix : Piper/Phonon pour une voix du catalogue
      // (sans clonage), le moteur de clonage précédent pour un clone
      const piper = referenceId.match(/^piper:([^:]+)(?::(\d+))?$/);
      const phonon = referenceId.match(/^phonon:([A-Za-z0-9_-]+)$/);
      const reglages = reglagesVoix(book, speakerId);
      const corps = piper
        ? { texte: text, piper_voix: piper[1], piper_locuteur: piper[2] != null ? Number(piper[2]) : 0,
            vitesse: reglages.vitesse, tonalite: reglages.tonalite }
        : phonon
          ? { texte: text, phonon_voix: phonon[1],
              vitesse: reglages.vitesse, tonalite: reglages.tonalite }
          : { texte: text, reference_id: referenceId,
              vitesse: reglages.vitesse, tonalite: reglages.tonalite };
      const response = await fetch("/api/generer", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(corps),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.detail || "génération impossible");
      let job;
      for (;;) {
        await new Promise((resolve) => setTimeout(resolve, 1200));
        const stateResponse = await fetch(`/api/job/${payload.job}`);
        job = await stateResponse.json();
        if (!stateResponse.ok) throw new Error(job.detail || "suivi de génération indisponible");
        if (["pret", "erreur"].includes(job.etat)) break;
        if (status) status.textContent = `Génération du segment ${index} · ${job.etat}…`;
      }
      if (job.etat === "erreur") throw new Error(job.erreur || "erreur de synthèse");
      const empreinte = empreinteSegment(text, referenceId, reglages);
      const saved = await fetch(`/api/livres/${book.id}/chapitre/${chapterNum}/segment/${index}/audio`, {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fichier: job.fichier, empreinte }),
      });
      const savedPayload = await saved.json();
      if (!saved.ok) throw new Error(savedPayload.detail || "impossible d'enregistrer l'état audio du segment");
      const chapter = book.chapitres.find((c) => c.num === chapterNum);
      if (chapter) {
        chapter.audio_segments = chapter.audio_segments || {};
        chapter.audio_segments[String(index)] = { fichier: job.fichier, empreinte };
        chapter.audio_generes = Object.keys(chapter.audio_segments).length;
        const row = document.querySelector(`.chapter-row[data-chapter-num="${chapterNum}"] .chapter-etat`);
        if (row) row.textContent = `✓ ${chapter.voix?.length || 0} voix · ${chapter.segments || 0} phrases\n${chapter.audio_generes}/${chapter.segments || 0} audio`;
      }
      try { localStorage.setItem(segmentStorageKey(book.id, chapterNum, index, text, referenceId), job.fichier); } catch (_) { /* stockage navigateur désactivé */ }
      afficherAudioSegment(book, chapterNum, index, text, speakerId, actions, job.fichier);
      if (status) {
        const temps = job.mesures?.synthese != null ? ` · synthèse ${String(job.mesures.synthese).replace(".", ",")} s` : "";
        status.textContent = `Segment ${index} prêt${temps}`;
        status.className = "chapter-status saved";
      }
      return true;
    } catch (error) {
      if (status) { status.textContent = error.message; status.className = "chapter-status dirty"; }
      else notify(`Segment ${index} : ${error.message}`, "error");
      if (button) {
        button.disabled = false;
        button.textContent = button.classList.contains("segment-regenerate") ? "↻ Régénérer" : "Générer";
      }
      return false;
    }
  }

  function vueComparee(book, chapter, original, structure) {
    const chapterNum = chapter.num;
    const grid = document.createElement("div");
    grid.className = "cl-compare";
    const labels = document.createElement("div");
    labels.className = "cl-compare-labels";
    ["Texte d’origine", "Texte structuré · segments audio"].forEach((label) => {
      const heading = document.createElement("strong");
      heading.textContent = label;
      labels.appendChild(heading);
    });
    const body = document.createElement("div");
    body.className = "cl-compare-body";
    const alignment = document.createElement("div");
    alignment.className = "cl-compare-alignment cl-structured";

    const sourceParts = original.split(/([.!?…]+[ \t]*[»”"']*\s+)/u);
    const sourceSentences = [];
    for (let i = 0; i < sourceParts.length; i += 2) {
      const phrase = `${sourceParts[i] || ""}${sourceParts[i + 1] || ""}`.trim();
      if (phrase) sourceSentences.push(phrase);
    }
    const normalize = (value) => value.toLocaleLowerCase("fr-FR").normalize("NFD")
      .replace(/\p{M}/gu, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    const words = (value) => normalize(value).split(/\s+/).filter(Boolean);
    const similarity = (leftText, rightText) => {
      const a = words(leftText); const b = words(rightText);
      if (!a.length || !b.length) return 0;
      let previous = new Uint16Array(b.length + 1);
      for (const word of a) {
        const current = new Uint16Array(b.length + 1);
        for (let j = 1; j <= b.length; j += 1) {
          current[j] = word === b[j - 1] ? previous[j - 1] + 1 : Math.max(previous[j], current[j - 1]);
        }
        previous = current;
      }
      return (2 * previous[b.length]) / (a.length + b.length);
    };
    const segments = structure.split("\n").map((raw) => {
      const line = raw.trim();
      if (!line) return null;
      const match = MARQUEUR_VOIX.exec(line);
      const id = match ? (match[1] || match[2]).toLowerCase() : "narrateur";
      const text = (match ? line.slice(match[0].length) : line).trim();
      return text ? { id, text } : null;
    }).filter(Boolean);

    let sourceAt = 0;
    const correspondances = segments.map((segment) => {
      let best = { end: sourceAt, score: 0, text: "" };
      let candidate = "";
      for (let end = sourceAt; end < Math.min(sourceSentences.length, sourceAt + 14); end += 1) {
        candidate += `${sourceSentences[end]} `;
        const score = similarity(candidate, segment.text);
        if (score > best.score) best = { end: end + 1, score, text: sourceSentences.slice(sourceAt, end + 1).join(" ") };
        if (normalize(candidate) === normalize(segment.text)) {
          best = { end: end + 1, score: 1, text: sourceSentences.slice(sourceAt, end + 1).join(" ") };
          break;
        }
      }
      if (best.score < 0.38) return { ...segment, original: "", matched: false };
      sourceAt = best.end;
      return { ...segment, original: best.text, matched: true };
    });

    const addPair = (segment, index) => {
      const pair = document.createElement("div");
      pair.className = "cl-compare-pair";
      const source = document.createElement("div");
      source.className = `cl-source-cell${segment.matched === false ? " non-aligne" : ""}`;
      source.textContent = segment.original || "Aucune correspondance exacte dans la source";
      const role = genreVoix(book.cast || [], segment.id);
      const right = document.createElement("div");
      right.className = `cl-segment-row cl-row ${role}`;
      right.dataset.speaker = segment.id;
      right.dataset.segmentIndex = String(index + 1);
      const head = document.createElement("div");
      head.className = "cl-segment-head";
      const number = document.createElement("span");
      number.className = "cl-segment-num";
      number.textContent = `ID ${String(index + 1).padStart(3, "0")}`;
      const speaker = document.createElement("span");
      speaker.className = `cl-chip ${role}`;
      speaker.textContent = nomVoix(book, segment.id);
      head.append(number, speaker);
      const text = document.createElement("div");
      text.className = "cl-text";
      text.textContent = segment.text;
      const audioActions = document.createElement("span");
      audioActions.className = "cl-segment-audio";
      const savedFile = segmentFichier(book, chapterNum, index + 1, segment.text, book.voix_assignees?.[segment.id] || "",
        reglagesVoix(book, segment.id));
      afficherAudioSegment(book, chapterNum, index + 1, segment.text, segment.id, audioActions, savedFile);
      right.append(head, text, audioActions);
      pair.append(source, right);
      alignment.appendChild(pair);
    };

    correspondances.forEach(addPair);
    const restants = sourceSentences.slice(sourceAt);
    if (restants.length) {
      const unmatched = document.createElement("div");
      unmatched.className = "cl-compare-pair cl-unmatched";
      const source = document.createElement("div");
      source.className = "cl-source-cell";
      source.textContent = restants.join(" ");
      const note = document.createElement("div");
      note.className = "cl-source-cell cl-unmatched-note";
      note.textContent = "Texte source restant sans segment correspondant — à vérifier avant génération.";
      unmatched.append(source, note);
      alignment.appendChild(unmatched);
    }
    body.appendChild(alignment);
    grid.append(labels, body);
    return grid;
  }

  function modeEditeur(book, chapter, cle) {
    const draft = chapterDrafts.get(cle) || { texte: null, titre: chapter.titre, dirty: false, savedAt: null };
    chapterDrafts.set(cle, draft);

    const edit = document.createElement("div");
    edit.className = "chapter-edit";
    edit.dataset.chapter = cle;
    edit.dataset.titre = chapter.titre;

    const head = document.createElement("div");
    head.className = "chapter-edit-head";
    const input = document.createElement("input");
    input.type = "text";
    input.className = "chapter-title-input";
    input.value = draft.titre;
    input.setAttribute("aria-label", "Titre du chapitre");
    input.placeholder = "Titre du chapitre";
    const stats = document.createElement("span");
    stats.className = "chapter-stats";
    head.append(input, stats);

    const legende = document.createElement("div");
    legende.className = "chapter-voices";
    legende.hidden = true;

    const textarea = document.createElement("textarea");
    textarea.className = "chapter-textarea";
    textarea.spellcheck = false;
    textarea.value = draft.texte ?? chapterTexts.get(cle) ?? "";
    textarea.disabled = !chapterTexts.has(cle) && draft.texte == null;

    const foot = document.createElement("div");
    foot.className = "chapter-edit-foot";
    const saveBtn = document.createElement("button");
    saveBtn.className = "pill-light";
    saveBtn.type = "button";
    saveBtn.textContent = "Enregistrer";
    const splitBtn = document.createElement("button");
    splitBtn.className = "pill-light";
    splitBtn.type = "button";
    splitBtn.textContent = "Scinder au curseur";
    splitBtn.title = "Coupe le chapitre en deux à la position du curseur (utile pour les EPUB au sommaire cassé)";
    const redecouperBtn = document.createElement("button");
    redecouperBtn.className = "pill-light";
    redecouperBtn.type = "button";
    redecouperBtn.textContent = "Redécouper phrase par phrase";
    redecouperBtn.title = "Rescinde chaque segment en phrases complètes, coupées aux clauses si trop longues (les audios générés du chapitre sont invalidés). Utile pour un chapitre analysé par paragraphes : le rythme et la fidélité de lecture s'améliorent.";
    const status = document.createElement("span");
    status.className = "chapter-status";
    foot.append(saveBtn, splitBtn, redecouperBtn, status);

    edit.append(head, legende, textarea, foot);

    let saving = false;
    const updateStats = () => {
      const mots = (textarea.value.match(/\S+/g) || []).length;
      stats.textContent = `${mots.toLocaleString("fr-FR")} mots · ${dureeEstimee(mots)}`;
      const ids = [...new Set([...textarea.value.matchAll(/^\/\/\/\s*([a-zA-Z0-9_-]+)\s+/gm)]
        .concat([...textarea.value.matchAll(/^\[([a-zA-Z0-9_-]+)\]\s*/gm)])
        .map((m) => m[1].toLowerCase()))];
      legende.textContent = "";
      legende.hidden = ids.length === 0;
      ids.forEach((id) => {
        const chip = document.createElement("span");
        chip.className = `cast-chip ${genreVoix(book.cast || [], id)}`;
        const role = genreVoix(book.cast || [], id);
        const symbole = role === "homme" ? "♂" : role === "femme" ? "♀" : role === "narrateur" ? "✓" : "·";
        const icone = document.createElement("i");
        icone.textContent = symbole;
        icone.setAttribute("aria-hidden", "true");
        chip.append(icone, document.createTextNode(nomVoix(book, id)));
        legende.appendChild(chip);
      });
    };
    const paintDirty = () => {
      const served = chapterTexts.get(cle);
      const dirty = served != null && (textarea.value !== served || input.value !== edit.dataset.titre);
      draft.texte = textarea.value;
      draft.titre = input.value;
      draft.dirty = dirty;
      if (dirty) draft.savedAt = null;
      saveBtn.disabled = saving || !dirty;
      status.textContent = dirty ? "Modifié — non enregistré"
                                 : (draft.savedAt ? "Enregistré" : "");
      status.className = `chapter-status ${dirty ? "dirty" : "saved"}`;
    };

    input.addEventListener("input", paintDirty);
    textarea.addEventListener("input", () => { updateStats(); paintDirty(); });
    textarea.addEventListener("keydown", (event) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        saveChapter();
      }
    });
    saveBtn.addEventListener("click", saveChapter);
    splitBtn.addEventListener("click", splitChapter);
    redecouperBtn.addEventListener("click", () => redecouperChapitre(book, chapter.num, redecouperBtn));

    async function saveChapter() {
      if (saveBtn.disabled || saving) return;
      saving = true;
      saveBtn.disabled = true;
      status.textContent = "Enregistrement…";
      status.className = "chapter-status";
      try {
        const response = await fetch(`/api/livres/${book.id}/chapitre/${chapter.num}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ texte: textarea.value, titre: input.value }),
        });
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.detail || "enregistrement impossible");
        chapterTexts.set(cle, payload.texte);
        draft.texte = payload.texte;
        draft.titre = payload.titre;
        draft.dirty = false;
        draft.savedAt = Date.now();
        textarea.value = payload.texte;
        edit.dataset.titre = payload.titre;
        updateStats();
        paintDirty();
        notify("Chapitre enregistré");
        await refreshBooks();
      } catch (error) {
        notify(`Enregistrement impossible : ${error.message}`, "error");
        saving = false;
        paintDirty();
      }
    }

    async function splitChapter() {
      const position = textarea.selectionStart;
      if (!position || position >= textarea.value.length) {
        notify("Place le curseur à l'endroit où couper le chapitre.", "error");
        return;
      }
      if (!window.confirm("Scinder le chapitre à la position du curseur ?")) return;
      splitBtn.disabled = true;
      try {
        const response = await fetch(`/api/livres/${book.id}/chapitre/${chapter.num}/scinder`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ texte: textarea.value, position, titre1: input.value }),
        });
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.detail || "scission impossible");
        for (let num = chapter.num; num <= book.chapitres.length + 1; num += 1) {
          const ancienne = `${book.id}:${num}`;
          chapterTexts.delete(ancienne);
          chapterDrafts.delete(ancienne);
          modesChapitre.delete(ancienne);
        }
        chapitreOuvert = chapter.num + 1;
        notify("Chapitre scindé en deux.");
        await refreshBooks();
      } catch (error) {
        splitBtn.disabled = false;
        notify(`Scission impossible : ${error.message}`, "error");
      }
    }

    updateStats();
    paintDirty();
    return edit;
  }

  async function loadChapter(book, num) {
    const cle = `${book.id}:${num}`;
    if (chapterTexts.has(cle)) {
      chapterPainters.get(cle)?.();
      return;
    }
    const painter = chapterPainters.get(cle);
    if (painter) {
      const edit = document.querySelector(`.chapter-edit[data-chapter="${cle}"] textarea`);
      if (edit) edit.placeholder = "Chargement du chapitre…";
    }
    try {
      const response = await fetch(`/api/livres/${book.id}/chapitre/${num}`);
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.detail || "chapitre indisponible");
      chapterTexts.set(cle, payload.texte);
      chapterSources.set(cle, payload.texte_source || payload.texte.replace(/^(?:\/\/\/\s*[a-zA-Z0-9_-]+\s+|\[[a-zA-Z0-9_-]+\]\s*)/gm, ""));
      chapterPainters.get(cle)?.();
    } catch (error) {
      const zone = document.querySelector(`.chapter-edit[data-chapter="${cle}"] textarea`);
      if (zone) zone.placeholder = `Chargement impossible : ${error.message}`;
      notify(`Chapitre indisponible : ${error.message}`, "error");
    }
  }

  function bindBooksEvents() {
    $("ajouterLivre").addEventListener("click", () => $("fichierLivre").click());
    $("fichierLivre").addEventListener("change", (event) => {
      const [file] = event.target.files || [];
      if (file) importBook(file);
      event.target.value = "";
    });
    $("iaEnregistrer").addEventListener("click", saveIaConfig);
    $("iaTester").addEventListener("click", testIa);
    $("iaNouveau").addEventListener("click", nouveauProfilIa);
    const drop = $("bookDrop");
    ["dragenter", "dragover"].forEach((name) => drop.addEventListener(name, (event) => {
      event.preventDefault();
      drop.classList.add("drag");
    }));
    ["dragleave", "drop"].forEach((name) => drop.addEventListener(name, (event) => {
      event.preventDefault();
      drop.classList.remove("drag");
    }));
    drop.addEventListener("drop", (event) => {
      const file = [...(event.dataTransfer?.files || [])].find((f) => /\.epub$/i.test(f.name));
      if (file) importBook(file);
      else notify("Dépose un fichier EPUB.", "error");
    });
  }

  /* ---------------------- État système & extinction ---------------------- */
  let engineLoading = false;

  function setEngineUI(system) {
    const labels = { dots: "dots.tts", qwen3: "Qwen3 · 0,6B", pocket: "Pocket TTS", piper: "Piper", phonon: "Phonon FR", voxcpm2: "VoxCPM2" };
    const label = labels[system.moteur] || system.moteur;
    $("modelPresence").innerHTML = `<i></i>${label}`;
    document.querySelectorAll(".engine").forEach((button) => {
      const active = button.dataset.moteur === system.moteur;
      button.classList.toggle("active", active);
      button.setAttribute("aria-pressed", String(active));
      button.disabled = !system.modele && !system.erreur;
    });
  }

  async function refreshSystem() {
    if (shuttingDown) return;
    const labels = { dots: "dots.tts", qwen3: "Qwen3-TTS 0,6B", pocket: "Pocket TTS", piper: "Piper", phonon: "Phonon FR", voxcpm2: "VoxCPM2" };
    try {
      const system = await (await fetch("/api/etat")).json();
      const ancienMoteur = moteurActif;
      moteurActif = system.moteur || "";
      if (moteurActif !== ancienMoteur) refreshModeles();
      if (system.version) {
        $("version").textContent = system.version;
        $("versionFooter").textContent = system.version;
        $("versionReglages").textContent = system.version;
      }
      setPresence($("serverPresence"), "ready");
      setPresence($("modelPresence"), system.modele ? "ready" : "wait");
      const cote = $("etatCote");
      if (cote) {
        const pret = Boolean(system.modele);
        cote.textContent = pret ? `${labels[system.moteur] || system.moteur} · prêt` : "Moteur en chargement…";
      }
      const detail = $("etatCoteDetail");
      if (detail) {
        const nVoix = voices.length + piperVoices.length + phononVoices.length;
        detail.textContent = phononTelechargement.actif
          ? `voix Phonon ${phononTelechargement.faits}/${phononTelechargement.total}…`
          : `v${system.version || "…"} · ${nVoix ? `${nVoix} voix` : "100 % local"}`;
      }
      setEngineUI(system);
      if (!generating) {
        if (system.erreur) {
          engineLoading = false;
          const recovery = $("recuperationMoteur");
          recovery.hidden = false;
          $("erreurMoteur").textContent = `Échec du chargement : ${system.erreur}.`;
          $("installerDependance").textContent = `Installer ${labels[system.moteur] || system.moteur}`;
          // l'id du modèle diffère parfois du nom du moteur (phonon → phonon-fr)
          const modeleId = { phonon: "phonon-fr", qwen3: "qwen3-tts", pocket: "pocket-tts", piper: "piper" }[system.moteur] || system.moteur;
          $("installerDependance").onclick = () => installerModele(modeleId, true);
          setPanelStatus("Moteur indisponible — une installation est nécessaire.");
          setTakeStatus("Le moteur n’a pas pu démarrer. Installe le composant requis puis réessaie.", "error");
        } else if (!system.modele) {
          $("recuperationMoteur").hidden = true;
          engineLoading = true;
          const labels = { dots: "dots.tts", qwen3: "Qwen3-TTS 0,6B", pocket: "Pocket TTS", piper: "Piper", phonon: "Phonon FR", voxcpm2: "VoxCPM2" };
          setPanelStatus(`Chargement de ${labels[system.moteur] || system.moteur}…`, true);
        } else if (engineLoading) {
          $("recuperationMoteur").hidden = true;
          engineLoading = false;
          setPanelStatus(PANNEAU_AIDE);
          setTakeStatus("La cabine est prête — écris ton texte.");
        }
      }
    } catch (_) {
      setPresence($("serverPresence"), "");
      setPresence($("modelPresence"), "");
    }
  }

  async function switchEngine(moteur) {
    if (shuttingDown || generating) return;
    try {
      const response = await fetch("/api/moteur", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ moteur }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.detail || "changement impossible");
      engineLoading = true;
      const labels = { dots: "dots.tts", qwen3: "Qwen3-TTS 0,6B", pocket: "Pocket TTS", piper: "Piper", phonon: "Phonon FR", voxcpm2: "VoxCPM2" };
      setPanelStatus(moteur === "piper"
        ? "Ouverture du catalogue de voix…"
        : moteur === "phonon"
          ? "Chargement de Phonon FR (quelques secondes)…"
          : `Chargement de ${labels[moteur] || moteur}…`, true);
      setTakeStatus(moteur === "piper"
        ? "Chargement du moteur Piper (quelques secondes)…"
        : moteur === "phonon"
          ? "Chargement du moteur Phonon (quelques secondes)…"
          : "Changement de moteur en cours (~1-2 min)…");
      if (moteur === "piper") notify("Moteur Piper — prêt en quelques secondes.");
      else if (moteur === "phonon") notify("Moteur Phonon — prêt en quelques secondes.");
      else notify("Changement de moteur — le chargement prend une à deux minutes.");
      refreshSystem();
    } catch (error) {
      notify(`Changement impossible : ${error.message}`, "error");
    }
  }

  async function stopStudio() {
    if (shuttingDown || !window.confirm("Éteindre le studio ? Le modèle VoxCPM et toute prise en cours seront arrêtés pour libérer la mémoire.")) return;
    shuttingDown = true;
    $("stopStudio").disabled = true;
    $("stopLabel").textContent = "Libération…";
    updateGenerateState();
    setAddBusy(true);
    setTakeStatus("Arrêt du studio et libération du modèle…");
    try {
      const response = await fetch("/api/arreter", { method: "POST" });
      if (!response.ok) throw new Error("le serveur a refusé l'arrêt");
      clearInterval(systemTimer);
      clearInterval(recordingClock);
      recorder?.state === "recording" && recorder.stop();
      recordingStream?.getTracks().forEach((track) => track.stop());
      previewAudio.pause();
      $("resultat").pause();
      setPresence($("serverPresence"), "");
      setPresence($("modelPresence"), "");
      setTakeStatus("Studio éteint — le modèle est libéré.", "good");
      setVoiceStatus("Studio éteint.");
      $("stopLabel").textContent = "Studio éteint";
      notify("Studio éteint, modèle libéré.");
    } catch (error) {
      shuttingDown = false;
      $("stopStudio").disabled = false;
      $("stopLabel").textContent = "Éteindre";
      setAddBusy(false);
      updateGenerateState();
      setTakeStatus(`Arrêt impossible : ${error.message}`, "error");
    }
  }

  /* ---------------------- Mode lecteur (plein écran) ---------------------- */
  // Le studio devient un livre : texte du chapitre, voix de chaque rôle,
  // karaoké mot à mot (estimé sur la durée du WAV), pages et paragraphes.
  const lecteur = {
    ouvert: false, book: null, chapitre: null, segments: [], blocs: [],
    index: 0, mode: "fichiers", fenetre: null, audio: null, enLecture: false, enPreparation: false,
    focus: false, suivi: true, guard: 0, taille: Number(localStorage.getItem("pk-voice-reader-size")) || 19,
  };

  function motsLecture(texte) {
    const mots = [];
    const motif = /\S+/g;
    for (let trouve = motif.exec(texte); trouve; trouve = motif.exec(texte)) {
      mots.push({ mot: trouve[0], debut: trouve.index, fin: trouve.index + trouve[0].length });
    }
    return mots;
  }

  /** Peint une phrase en mots ; le mot actif est surligné (karaoké). */
  function peintreMots(element, texte, actif) {
    element.textContent = "";
    const mots = motsLecture(texte);
    if (!mots.length) { element.textContent = texte; return; }
    let curseur = 0;
    const ajouterTexte = (valeur) => { if (valeur) element.appendChild(document.createTextNode(valeur)); };
    mots.forEach(({ mot, debut, fin }, i) => {
      ajouterTexte(texte.slice(curseur, debut));
      const span = document.createElement("span");
      span.className = i === actif ? "mot mot-actif" : "mot";
      span.textContent = mot;
      element.appendChild(span);
      curseur = fin;
    });
    ajouterTexte(texte.slice(curseur));
  }

  function nomRole(book, id) {
    return nomVoix(book, id);
  }

  function ouvrirLecteur(book, num) {
    const cle = `${book.id}:${num}`;
    const structure = chapterTexts.get(cle);
    const resume = book.chapitres.find(c => c.num === num);
    if (!structure || !resume) { notify("Ouvre d'abord le chapitre.", "error"); return; }
    const audio = resume.audio_segments || {};
    const segments = [];
    structure.split("\n").forEach(ligne => {
      const brut = ligne.trim();
      if (!brut) return;
      const trouve = MARQUEUR_VOIX.exec(brut);
      const id = trouve ? (trouve[1] || trouve[2]).toLowerCase() : "narrateur";
      const texte = (trouve ? brut.slice(trouve[0].length) : brut).trim();
      if (texte) segments.push({ id, texte, fichier: audio[String(segments.length + 1)]?.fichier || "" });
    });
    if (!segments.length) { notify("Aucun segment lisible dans ce chapitre.", "error"); return; }
    const blocs = [];
    segments.forEach((segment, i) => {
      const dernier = blocs[blocs.length - 1];
      if (dernier && dernier.id === segment.id) dernier.fin = i + 1;
      else blocs.push({ id: segment.id, debut: i, fin: i + 1 });
    });
    Object.assign(lecteur, {
      ouvert: true, book, chapitre: resume, segments, blocs, index: 0, fenetre: null,
      mode: segments.every(s => s.fichier) ? "fichiers" : "direct", enLecture: false, suivi: true, focus: false,
    });
    dessinerLecteur();
  }

  const FENETRE_LECTURE = 6;   // phrases synthétisées d'avance : borne le moteur et la mémoire

  function fermerLecteur() {
    pauseLecteur();
    arreterFenetre();
    lecteur.ouvert = false;
    const zone = $("lecteur"); zone.hidden = true; zone.innerHTML = "";
    lecteur.book = null; lecteur.segments = []; lecteur.blocs = []; lecteur.audio = null;
  }

  function dessinerLecteur() {
    const zone = $("lecteur");
    zone.hidden = false;
    zone.innerHTML = "";
    zone.style.setProperty("--reader-size", `${lecteur.taille}px`);

    const entete = document.createElement("header");
    entete.className = "reader-head";
    const fermer = document.createElement("button");
    fermer.className = "reader-close"; fermer.type = "button"; fermer.textContent = "×";
    fermer.setAttribute("aria-label", "Fermer le lecteur"); fermer.dataset.reader = "fermer";
    const titre = document.createElement("div");
    const sur = document.createElement("small"); sur.textContent = lecteur.book.titre;
    const fort = document.createElement("strong"); fort.textContent = lecteur.chapitre.titre || `Chapitre ${lecteur.chapitre.num}`;
    titre.append(sur, fort);
    const outils = document.createElement("div");
    outils.className = "reader-tools";
    [["moins", "A−", "Texte plus petit"], ["plus", "A+", "Texte plus grand"], ["focus", "▾", "Réduire les commandes"]].forEach(([action, label, aide]) => {
      const bouton = document.createElement("button");
      bouton.type = "button"; bouton.textContent = label; bouton.title = aide; bouton.dataset.reader = action;
      outils.appendChild(bouton);
    });
    entete.append(fermer, titre, outils);

    const corps = document.createElement("article");
    corps.className = "reader-body"; corps.id = "reader-body";
    lecteur.blocs.forEach((bloc, rang) => {
      const paragraphe = document.createElement("p");
      paragraphe.className = "reader-block";
      paragraphe.dataset.bloc = String(rang);
      if (bloc.id !== "narrateur" && bloc.id !== "narrator") {
        const orateur = document.createElement("span");
        orateur.className = "reader-speaker";
        orateur.textContent = nomRole(lecteur.book, bloc.id);
        paragraphe.appendChild(orateur);
      }
      for (let i = bloc.debut; i < bloc.fin; i += 1) {
        if (i > bloc.debut) paragraphe.appendChild(document.createTextNode(" "));
        const bouton = document.createElement("button");
        bouton.type = "button";
        bouton.className = "reader-seg";
        bouton.dataset.segment = String(i);
        bouton.textContent = lecteur.segments[i].texte;
        paragraphe.appendChild(bouton);
      }
      corps.appendChild(paragraphe);
    });

    const barre = document.createElement("footer");
    barre.className = "reader-bar";
    const sauts = document.createElement("div");
    sauts.className = "reader-jumps";
    [["bloc-prec", "¶ Préc.", "Paragraphe précédent"], ["page-prec", "‹ Page", "Page précédente"],
     ["page-suiv", "Page ›", "Page suivante"], ["bloc-suiv", "Suiv. ¶", "Paragraphe suivant"]].forEach(([action, label, aide]) => {
      const bouton = document.createElement("button");
      bouton.type = "button"; bouton.textContent = label; bouton.title = aide; bouton.dataset.reader = action;
      sauts.appendChild(bouton);
    });
    const transport = document.createElement("div");
    transport.className = "reader-transport";
    [["precedent", "⏮", "Segment précédent"], ["lecture", "▶", "Lire"], ["suivant", "⏭", "Segment suivant"]].forEach(([action, label, aide]) => {
      const bouton = document.createElement("button");
      bouton.type = "button"; bouton.textContent = label; bouton.title = aide; bouton.dataset.reader = action;
      if (action === "lecture") bouton.className = "reader-play";
      transport.appendChild(bouton);
    });
    const etat = document.createElement("div");
    etat.className = "reader-state";
    const compte = document.createElement("span"); compte.id = "reader-count";
    const jauge = document.createElement("i"); jauge.className = "reader-progress";
    const remplissage = document.createElement("b"); remplissage.id = "reader-progress";
    jauge.appendChild(remplissage);
    etat.append(compte, jauge);
    barre.append(sauts, transport, etat);

    const revenir = document.createElement("button");
    revenir.type = "button"; revenir.className = "reader-return"; revenir.dataset.reader = "revenir";
    revenir.textContent = "Revenir à la lecture"; revenir.hidden = true;

    zone.append(entete, corps, barre, revenir);
    majEtatLecteur();

    corps.addEventListener("scroll", () => {
      if (performance.now() < lecteur.guard) return;
      lecteur.suivi = false; revenir.hidden = false;
    }, { passive: true });
  }

  function majEtatLecteur() {
    if (!lecteur.ouvert) return;
    const compte = $("reader-count");
    if (compte) compte.textContent = `${lecteur.index + 1} / ${lecteur.segments.length}`;
    const bouton = document.querySelector('.reader-play');
    if (bouton) {
      bouton.textContent = lecteur.enLecture ? "❚❚" : lecteur.enPreparation ? "…" : "▶";
      bouton.title = lecteur.enLecture ? "Pause" : lecteur.enPreparation ? "La voix prépare la phrase…" : "Lire";
    }
    document.querySelectorAll(".reader-seg").forEach((element) => {
      element.classList.toggle("actif", Number(element.dataset.segment) === lecteur.index);
    });
  }

  /** Une seule phrase porte des mots peints : les précédentes reprennent leur texte. */
  function restaurerPeinture() {
    document.querySelectorAll(".reader-seg[data-peint]").forEach((element) => {
      const rang = Number(element.dataset.segment);
      if (rang === lecteur.index) return;
      element.textContent = lecteur.segments[rang].texte;
      delete element.dataset.peint;
    });
  }

  function centrerLecteur(element) {
    if (!lecteur.suivi || !element) return;
    const corps = $("reader-body");
    if (!corps) return;
    const zone = corps.getBoundingClientRect();
    const rect = element.getBoundingClientRect();
    if (rect.top < zone.top + zone.height * 0.22 || rect.bottom > zone.bottom - zone.height * 0.22) {
      lecteur.guard = performance.now() + 700;
      element.scrollIntoView({ block: "center", behavior: "smooth" });
    }
  }

  function majKaraoke() {
    const audio = lecteur.audio;
    if (!audio || !lecteur.enLecture) return;
    const segment = lecteur.segments[lecteur.index];
    if (!segment) return;
    const duree = Number.isFinite(audio.duration) ? audio.duration : 0;
    const jauge = $("reader-progress");
    if (jauge && duree > 0) jauge.style.width = `${Math.min(100, (audio.currentTime / duree) * 100)}%`;
    const mots = motsLecture(segment.texte);
    if (!mots.length || duree <= 0) return;
    const fin = mots[mots.length - 1].fin;
    const cible = Math.min(1, audio.currentTime / duree) * fin;
    let actif = 0;
    mots.forEach((mot, i) => { if (mot.debut <= cible) actif = i; });
    const element = document.querySelector(`.reader-seg[data-segment="${lecteur.index}"]`);
    if (!element) return;
    restaurerPeinture();
    element.dataset.peint = "1";
    peintreMots(element, segment.texte, actif);
    centrerLecteur(element.querySelector(".mot-actif") || element);
  }

  function pauseLecteur() {
    lecteur.enLecture = false;
    lecteur.enPreparation = false;
    if (lecteur.audio) { lecteur.audio.pause(); lecteur.audio = null; }
    restaurerPeinture();
    majEtatLecteur();
  }

  function arreterFenetre() {
    if (lecteur.fenetre) fetch(`/api/lire/${lecteur.fenetre.live}/arreter`, { method: "POST" }).catch(() => {});
    lecteur.fenetre = null;
  }

  /** Attend la phrase (index global) dans la fenêtre courante. */
  async function phrasePrete(index) {
    if (!lecteur.fenetre) return false;
    const response = await fetch(`/api/lire/${lecteur.fenetre.live}`);
    if (!response.ok) return false;
    const etat = await response.json();
    if (etat.etat === "erreur") throw new Error(etat.erreur || "synthèse impossible");
    return (etat.prets || 0) > index - lecteur.fenetre.debut;
  }

  /** Fenêtre glissante : seules les quelques phrases à venir sont synthétisées,
   *  la lecture ne bloque jamais le moteur pour tout un chapitre. */
  async function demarrerLive(depuis) {
    arreterFenetre();
    const fin = Math.min(lecteur.segments.length, depuis + FENETRE_LECTURE);
    const segments = lecteur.segments.slice(depuis, fin).map((segment) => {
      const reference = lecteur.book.voix_assignees?.[segment.id] || "";
      const reglages = reglagesVoix(lecteur.book, segment.id);
      const piper = reference.match(/^piper:([^:]+)(?::(\d+))?$/);
      const phonon = reference.match(/^phonon:([A-Za-z0-9_-]+)$/);
      return piper
        ? { texte: segment.texte, piper_voix: piper[1], piper_locuteur: Number(piper[2] || 0), ...reglages }
        : phonon
          ? { texte: segment.texte, phonon_voix: phonon[1], ...reglages }
          : { texte: segment.texte, reference_id: reference, ...reglages };
    });
    const response = await fetch("/api/lire", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ segments, respecter_segments: true }),
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.detail || "lecture impossible");
    lecteur.fenetre = { live: payload.lecture, debut: depuis, total: fin - depuis };
  }

  async function jouer(index) {
    if (!lecteur.ouvert) return;
    if (index < 0 || index >= lecteur.segments.length) { lecteur.index = Math.max(0, Math.min(index, lecteur.segments.length - 1)); pauseLecteur(); return; }
    pauseLecteur();
    lecteur.index = index;
    restaurerPeinture();
    lecteur.enPreparation = true;
    majEtatLecteur();
    let url;
    if (lecteur.mode === "fichiers") {
      url = `/api/audio/${encodeURIComponent(lecteur.segments[index].fichier)}`;
    } else {
      if (!lecteur.fenetre || index < lecteur.fenetre.debut || index >= lecteur.fenetre.debut + lecteur.fenetre.total) {
        await demarrerLive(index);
      }
      for (let essai = 0; essai < 2400; essai += 1) {
        if (!lecteur.ouvert) return;
        if (await phrasePrete(index)) break;
        await new Promise((resolve) => setTimeout(resolve, 400));
      }
      url = `/api/lire/${lecteur.fenetre.live}/${index - lecteur.fenetre.debut}`;
    }
    const audio = new Audio(url);
    lecteur.audio = audio;
    audio.addEventListener("timeupdate", majKaraoke);
    audio.addEventListener("ended", () => {
      if (lecteur.audio === audio) { lecteur.audio = null; void jouer(lecteur.index + 1); }
    });
    audio.addEventListener("error", () => {
      if (lecteur.audio === audio) { pauseLecteur(); notify("Lecture impossible pour ce passage.", "error"); }
    });
    audio.addEventListener("playing", () => { if (lecteur.audio === audio) { lecteur.enPreparation = false; majEtatLecteur(); } });
    lecteur.enLecture = true;
    lecteur.enPreparation = false;
    majEtatLecteur();
    try {
      await audio.play();
      const element = document.querySelector(`.reader-seg[data-segment="${index}"]`);
      centrerLecteur(element);
    } catch {
      pauseLecteur();
    }
  }

  function sauterBloc(direction) {
    const corps = $("reader-body");
    if (!corps) return;
    const blocs = [...corps.querySelectorAll(".reader-block")];
    const premier = corps.getBoundingClientRect().top;
    const courant = blocs.findIndex((bloc) => bloc.getBoundingClientRect().bottom > premier + 40);
    const cible = blocs[Math.max(0, Math.min(blocs.length - 1, (courant < 0 ? 0 : courant) + direction))];
    if (cible) { lecteur.guard = performance.now() + 700; cible.scrollIntoView({ block: "start", behavior: "smooth" }); }
  }

  function tournerPageLecteur(direction) {
    const corps = $("reader-body");
    if (!corps) return;
    lecteur.guard = performance.now() + 700;
    corps.scrollBy({ top: direction * (corps.clientHeight - 80), behavior: "smooth" });
  }

  function revenirLecture() {
    lecteur.suivi = true;
    const revenir = document.querySelector(".reader-return");
    if (revenir) revenir.hidden = true;
    const element = document.querySelector(`.reader-seg[data-segment="${lecteur.index}"]`);
    if (element) { lecteur.guard = performance.now() + 700; element.scrollIntoView({ block: "center", behavior: "smooth" }); }
  }

  function agentLecteur(action) {
    switch (action) {
      case "fermer": fermerLecteur(); break;
      case "moins": lecteur.taille = Math.max(15, lecteur.taille - 1); localStorage.setItem("pk-voice-reader-size", String(lecteur.taille)); $("lecteur").style.setProperty("--reader-size", `${lecteur.taille}px`); break;
      case "plus": lecteur.taille = Math.min(28, lecteur.taille + 1); localStorage.setItem("pk-voice-reader-size", String(lecteur.taille)); $("lecteur").style.setProperty("--reader-size", `${lecteur.taille}px`); break;
      case "focus": lecteur.focus = !lecteur.focus; $("lecteur").classList.toggle("focus", lecteur.focus); break;
      case "lecture": if (lecteur.enLecture) pauseLecteur(); else void jouer(lecteur.index).catch((error) => notify(`Lecture impossible : ${error.message}`, "error")); break;
      case "precedent": void jouer(lecteur.index - 1).catch((error) => notify(`Lecture impossible : ${error.message}`, "error")); break;
      case "suivant": void jouer(lecteur.index + 1).catch((error) => notify(`Lecture impossible : ${error.message}`, "error")); break;
      case "bloc-prec": sauterBloc(-1); break;
      case "bloc-suiv": sauterBloc(1); break;
      case "page-prec": tournerPageLecteur(-1); break;
      case "page-suiv": tournerPageLecteur(1); break;
      case "revenir": revenirLecture(); break;
      default: break;
    }
  }

  document.addEventListener("click", (event) => {
    const zone = $("lecteur");
    if (!zone || zone.hidden) return;
    const bouton = event.target instanceof Element ? event.target.closest("[data-reader]") : null;
    if (bouton) { agentLecteur(bouton.dataset.reader); return; }
    const segment = event.target instanceof Element ? event.target.closest("[data-segment]") : null;
    if (segment && zone.contains(segment)) {
      const rang = Number(segment.dataset.segment);
      if (lecteur.enLecture && rang === lecteur.index) pauseLecteur();
      else void jouer(rang).catch((error) => notify(`Lecture impossible : ${error.message}`, "error"));
    }
  });

  document.addEventListener("keydown", (event) => {
    const zone = $("lecteur");
    if (!zone || zone.hidden) return;
    if (event.key === "Escape") { fermerLecteur(); return; }
    if (event.key === " ") { event.preventDefault(); agentLecteur("lecture"); return; }
    if (event.key === "PageDown") { event.preventDefault(); tournerPageLecteur(1); }
    if (event.key === "PageUp") { event.preventDefault(); tournerPageLecteur(-1); }
  });

  /* ---------------------- Init ---------------------- */
  function bindEvents() {
    $("ajouterFichier").addEventListener("click", () => $("fichier").click());
    $("ajouterMicro").addEventListener("click", toggleRecording);
    $("fichier").addEventListener("change", (event) => {
      if (event.target.files?.[0]) loadVoice(event.target.files[0]);
      event.target.value = "";
    });
    $("vitesse").addEventListener("input", updatePace);
    $("tonalite").addEventListener("input", updateTonalite);
    updateTonalite();
    $("texte").addEventListener("input", () => {
      window.localStorage.setItem("pk-voice-studio-script", $("texte").value);
      updateEstimate();
      updateGenerateState();
    });
    $("generer").addEventListener("click", createTake);
    $("lire").addEventListener("click", demarrerLecture);
    $("liveStop").addEventListener("click", arreterLecture);
    $("stopStudio").addEventListener("click", stopStudio);
    $("hfBouton").addEventListener("click", enregistrerHfToken);
    document.querySelectorAll(".engine").forEach((button) => {
      button.addEventListener("click", () => switchEngine(button.dataset.moteur));
    });
    bindPreviewEvents();
    bindTranscribeEvents();
  }

  function init() {
    $("texte").value = window.localStorage.getItem("pk-voice-studio-script") || "";
    updatePace();
    bindEvents();
    bindBooksEvents();
    bindNavEvents();
    appliquerVue((location.hash || "#editor").slice(1), { pousserAncre: false });
    refreshVoices();
    loadPiperVoix();          // alimente aussi les associations de voix des livres
    rafraichirHfStatut();     // token Hugging Face : compte connecté ou absent
    refreshSystem();
    refreshModeles();
    refreshBooks();
    refreshAudios();
    loadIaConfig();
    systemTimer = setInterval(refreshSystem, 5000);
  }

  init();
})();
