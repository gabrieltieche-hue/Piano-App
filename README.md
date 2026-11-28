# Midee Piano

Compagnon d'apprentissage du piano dans le navigateur, en français, inspiré de [midee](https://github.com/aayushdutt/midee) : on ouvre une partition et les notes tombent sur un piano 88 touches, avec un moteur audio échantillonné et une détection de votre jeu **au microphone** (aucun câble MIDI nécessaire).

Tout tourne localement dans un seul onglet : pas de serveur, pas d'envoi de fichier, pas de compte.

---

## Fonctionnalités

**Import local**
- MIDI (`.mid` / `.midi`), MusicXML, PDF et photos de partition (OMR local).
- Bibliothèque persistée en IndexedDB, éditeur de retouche des notes (hauteur, main, doigté).

**Visualisation**
- Piano-roll défilant sur 88 touches, couleurs par main, halo lumineux à l'approche du clavier, particules.
- Notation **Do Ré Mi** (jamais de lettres anglaises), doigtés affichés uniquement s'ils existent dans le fichier.
- Clavier virtuel jouable au doigt, à la souris ou au clavier d'ordinateur (disposition AZERTY-friendly autour de Do4).
- Web MIDI avec pédale de sustain (CC64) pour ceux qui ont un câble.
- Bandeau de partition synchronisé, grille de mesures et de temps.

**Modes de travail**
| Mode | Comportement |
|---|---|
| **Libre** | Jeu libre polyphonique, aucune partition requise, lecture d'accords en français. |
| **Écoute** | La pièce se joue seule, les touches s'allument. |
| **Attente** | Le temps s'arrête jusqu'à ce que vous jouiez les bonnes notes (tolérance d'accord, notes à maintenir, pédale). |
| **Rythme** | La pièce défile, chaque note est jugée (parfait / bien / en retard / faux / manquée). |

Autres outils : boucle A-B par mesure, respiration entre les boucles, progression automatique de tempo après une boucle réussie, métronome audio ou visuel, verrouillage d'écran tactile, wake-lock, installation PWA hors-ligne.

**Sans câble**
Le micro de la tablette est analysé localement (aucun envoi réseau). Un réseau de neurones polyphonique ([PitchPlease](https://github.com/markusstrasser/pitchplease), MIT) tourne dans un `AudioWorklet` en WebAssembly SIMD : 88 touches suivies à ~86 trames/s, F1 0,68 en modèle `fast` (50 ms de latence) et 0,73 en modèle `piano` (40 ms) sur MAESTRO — contre 0,375 pour l'ancien sélecteur FFT. Le modèle léger est utilisé par défaut, et la latence du détecteur est compensée pour que le jugement rythmique colle à l'attaque réelle. Un repli spectral prend le relais si le WebAssembly ou les poids ne sont pas disponibles.

---

## Moteur audio

Le cœur du projet, réécrit pour ne plus perdre de notes et pour sonner comme un piano :

- **Banque d'échantillons générée au démarrage** — un échantillon tous les 3 demi-tons (30 au total), rendus en tâche de fond via `OfflineAudioContext` : partiels inharmoniques, deux cordes légèrement désaccordées sur les premiers partiels, décroissance par partiel, bruit de marteau. Les octaves centrales sont rendues en premier.
- **Polyphonie 96 voix** (6 maximum par hauteur), vol de voix uniquement au plafond réel, en préférant les queues déjà relâchées.
- **Programmation à l'horloge audio** : chaque note est planifiée ~180 ms à l'avance avec un curseur qui avance strictement, donc une image d'animation en retard ne peut plus faire disparaître une note. La lecture de la banque coûte un seul `AudioBufferSourceNode` par note, bien moins cher que des oscillateurs live.
- **Réverbération hall** par réseau de délais (sans `ConvolverNode`, pour épargner les tablettes) et **limiteur** master.
- Repli procédural instantané tant que la banque se rend : le premier tap n'est jamais muet.

---

## Détection des notes au micro

Le détecteur est le point faible historique d'un compagnon de piano : un pic FFT manque les attaques douces et invente des octaves. Il est maintenant remplacé par un vrai modèle entraîné, sans rien envoyer sur le réseau.

- **Modèle** de `@markusstrasser/pitchplease` (MIT, 86 425 paramètres, 545 Ko, zéro dépendance) exécuté dans un `AudioWorklet` : CQT en streaming et tête convolutive produisant les 88 probabilités de touches toutes les 11,6 ms, avec hystérésis on/off par touche (0,70 / 0,42). `fast` tourne par défaut (1× le coût audio, F1 0,679, 50 ms) ; sur une machine à ≥ 8 cœurs dont le thread audio reste sous 10 %, le service passe une fois à `piano` (2,1×, F1 0,729, 40 ms), sonde le résultat pendant 1 s et revient à `fast` si la charge dépasse 42 %.
- **Assets auto-hébergés** : `scripts/copy-pitchplease-assets.mjs` copie `engine/` (worklet + noyaux WASM SIMD/relaxed) et `models/` dans `public/pitchplease/`, puis `assetBaseUrl` les pointe explicitement — un bundle Vite casserait sinon les chemins relatifs du paquet. Le service worker les met en cache à la première utilisation, donc la détection fonctionne aussi hors-ligne.
- **Événements propres** : `src/utils/noteEventTracker.ts` transforme les trames en attaques et relâchers. Une touche doit tenir **2 trames** avant de sonner (les fantômes d'une trame disparaissent), avec l'horodatage conservé de la première trame. Un relâchement demande **3 trames manquantes** (une trame incertaine ne coupe plus une note tenue), une note re-entendue moins de **100 ms** après son relâchement n'est pas rejouée (clic de fin de note, coup sur le meuble), et rien ne reste allumé au-delà de 10 s.
- **Veto physique** : avant qu'une nouvelle touche sonne, le signal brut est vérifié (`hasPhysicalEvidenceForNote`) — énergie au-dessus du silence calibré, et vrai fondamental à la hauteur annoncée. Un souffle, une voix ou un doublage d'octave sont refusés ; une octave réellement jouée reste acceptée. Au **silence** (niveau sous le seuil pendant 120 ms), toutes les touches sont relâchées d'office : aucune note ne peut rester bloquée sur un bruit de fond.
- **Seuil de confiance par mode** : 0,75 en Attente/Rythme (une attaque douce doit pouvoir valider), **0,81 en Libre** où une note fantôme serait visible. La calibration fait varier ce seuil de 0,60 (jeu très doux) à 0,85 (pièce bruyante). Sur un jeu d'accords de piano synthétisé avec le timbre de l'app, ce réglage fait passer la précision de 0,65 à **0,91–0,95** en Libre sans perdre une seule note attendue (rappel 1,0).
- **Compensation de latence** : chaque événement est horodaté de `performance.now()` moins `emitTime - time` du détecteur, et cet horodatage remonte jusqu'au jugement rythmique : « parfait / en retard » porte sur le geste physique, pas sur les ~40 ms de retard du modèle.
- **Ciblage partition** : en modes Attente et Rythme, les attaques des 120 dernières millisecondes sont confrontées aux seules notes attendues, avec cooldown de 140 ms par touche. En Libre et Écoute, toute la polyphonie est transmise au clavier et au ruban visuel.
- **Sobriété CPU** : `stats.cpuLoad` est surveillé dans le thread audio. Le noyau JavaScript (sans SIMD) reste toujours sur `fast`, une charge `piano` > 0,62 pendant ~0,5 s redescend sur `fast`, et le niveau du VU-mètre n'est échantillonné qu'à 20 Hz sur une fenêtre de 2048 échantillons — au lieu de copier 8192 échantillons à chaque image d'animation.
- **Pause automatique** : le modèle ne tourne que lorsque le mode courant écoute vraiment. Pendant la lecture en mode Écoute, ou quand le transport est arrêté en Attente/Rythme, le détecteur est mis en pause (`togglePause`) et les touches sonnantes sont relâchées ; la reprise est immédiate, sans redemander le micro.
- **Repli** : si l'`AudioWorklet`, le WASM ou les poids manquent, l'ancien détecteur spectral (Goertzel + peigne harmonique) reprend automatiquement, et la feuille de calibration indique lequel des deux moteurs écoute.

La sensibilité de calibration (0,5× à 2×) déplace le seuil d'acceptation des probabilités autour du point de fonctionnement du modèle : plus strict dans une pièce bruyante, plus permissif sur un jeu très doux.

---

## Performance

Les scores importés peuvent contenir des milliers de notes ; tout ce qui tournait « à chaque image » a été borné :

- planification audio par curseur (une visite par note, jamais de balayage complet),
- rendu canvas limité à la tranche visible (recherche binaire + durée maximale de note),
- surbrillance, fautes du mode Rythme et candidats micro résolus par recherche binaire,
- buffers FFT réutilisés dans le détecteur de hauteur (fin des allocations de plusieurs Mo/s).

---

## Stack

React 19 · TypeScript · Vite 8 · Tailwind CSS 4 · `vite-plugin-pwa` · `pdfjs-dist` · `jszip` · `lucide-react` · `@markusstrasser/pitchplease`
Gestionnaire de paquets : **Bun** (`bun.lock`).

Le synthétiseur et le DSP de repli sont écrits à la main sur la Web Audio API ; la détection temps réel s'appuie sur le modèle PitchPlease (MIT), auto-hébergé dans `public/pitchplease/`.

---

## Démarrer

```bash
bun install
bun run dev        # http://localhost:3000
```

Autres commandes :

```bash
bun run build      # build de production (PWA incluse)
bun run preview    # sert le build
bun run lint       # vérification TypeScript (tsc --noEmit)
bunx tsx --test src/utils/musicEngine.test.ts src/utils/noteTimeline.test.ts
```

Le navigateur doit être autorisé à lire le micro pour les modes sans câble ; l'audio démarre au premier geste (politique d'autoplay).

---

## Structure

```
src/
  App.tsx                     orchestration : transport, modes, jugements, entrées
  components/
    FallingNotesCanvas.tsx    rendu canvas du piano-roll (slice visible uniquement)
    VirtualKeyboard.tsx       clavier 88 touches
    TopToolbar.tsx            barre d'outils responsive
    MeasureTimeline.tsx       mesures, boucle A-B
    PracticeControlsBar.tsx   transport, tempo, options
    LibraryImportModal.tsx    bibliothèque et import universel
    NoteRetouchEditor.tsx     édition des notes
    SheetMusicStrip.tsx       partition synchronisée
    SettingsDrawer.tsx        réglages
  services/
    audioEngine.ts            synthé échantillonné, voix, réverbe, limiteur
    micAudioInputService.ts   capture micro, ciblage partition, repli DSP
    neuralPitchDetector.ts    détecteur polyphonique PitchPlease (worklet + WASM)
    webMidiService.ts         Web MIDI + sustain
    libraryDb.ts              persistance IndexedDB
    pdfImportService.ts       rasterisation PDF
  utils/
    noteTimeline.ts           recherche binaire + curseur d'ordonnancement
    practiceEngine.ts         temps, mesures, boucles, jugements
    acousticPitchEngine.ts    DSP de repli : Goertzel, FFT, détection polyphonique
    noteEventTracker.ts       trames de probabilités → attaques / relâchers
    midiParser.ts             parseur MIDI binaire
    musicXmlParser.ts         parseur MusicXML
    omrEngine.ts              reconnaissance de partition sur photo
    solfege.ts                Do Ré Mi, disposition du clavier
    starterPieces.ts          morceaux fournis
```

---

## Tests

36 tests couvrent la notation, les signatures rythmiques, les jugements, les parseurs MIDI/MusicXML, l'OMR, le DSP polyphonique, les événements du détecteur neuronal (confirmation, seuil, relâchement, anti-doublon, veto physique) et l'ordonnancement (dont un test de régression qui prouve qu'une image d'animation de 900 ms ne fait perdre aucune note).

---

## Limites connues

- Le rendu sonore n'est pas testé automatiquement (pas de sortie audio en CI) ; la programmation des notes l'est.
- La détection micro reste sensible à l'acoustique de la pièce : la calibration est recommandée avant une séance. Le modèle piano est optimisé pour le piano acoustique et électrique ; sur un timbre très éloigné (nappe de synthé, percussion), la précision baisse et le repli spectral peut être préférable.
- L'OMR sur photo est volontairement conservateur ; l'éditeur de retouche sert à corriger les cas difficiles.
- Interface pensée d'abord pour tablette en paysage ; en dessous de 400 px l'en-tête passe sur trois lignes.

---

## Crédits

Inspiré par [midee](https://github.com/aayushdutt/midee) (visualiseur MIDI navigateur). Interface, moteur audio et fonctionnalités d'apprentissage propres à ce projet.
