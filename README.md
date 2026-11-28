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
Le micro de la tablette est analysé localement (aucun envoi réseau) : détection polyphonique jusqu'à 4 voix, rejet des fantômes d'octave et de quinte, latence de détection ~26 ms, calibration guidée du bruit de fond et de la frappe.

---

## Moteur audio

Le cœur du projet, réécrit pour ne plus perdre de notes et pour sonner comme un piano :

- **Banque d'échantillons générée au démarrage** — un échantillon tous les 3 demi-tons (30 au total), rendus en tâche de fond via `OfflineAudioContext` : partiels inharmoniques, deux cordes légèrement désaccordées sur les premiers partiels, décroissance par partiel, bruit de marteau. Les octaves centrales sont rendues en premier.
- **Polyphonie 96 voix** (6 maximum par hauteur), vol de voix uniquement au plafond réel, en préférant les queues déjà relâchées.
- **Programmation à l'horloge audio** : chaque note est planifiée ~180 ms à l'avance avec un curseur qui avance strictement, donc une image d'animation en retard ne peut plus faire disparaître une note. La lecture de la banque coûte un seul `AudioBufferSourceNode` par note, bien moins cher que des oscillateurs live.
- **Réverbération hall** par réseau de délais (sans `ConvolverNode`, pour épargner les tablettes) et **limiteur** master.
- Repli procédural instantané tant que la banque se rend : le premier tap n'est jamais muet.

---

## Performance

Les scores importés peuvent contenir des milliers de notes ; tout ce qui tournait « à chaque image » a été borné :

- planification audio par curseur (une visite par note, jamais de balayage complet),
- rendu canvas limité à la tranche visible (recherche binaire + durée maximale de note),
- surbrillance, fautes du mode Rythme et candidats micro résolus par recherche binaire,
- buffers FFT réutilisés dans le détecteur de hauteur (fin des allocations de plusieurs Mo/s).

---

## Stack

React 19 · TypeScript · Vite 8 · Tailwind CSS 4 · `vite-plugin-pwa` · `pdfjs-dist` · `jszip` · `lucide-react`
Gestionnaire de paquets : **Bun** (`bun.lock`).

Pas de dépendance audio externe : tout le synthétiseur et le DSP sont écrits à la main sur la Web Audio API.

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
    micAudioInputService.ts   capture micro et boucle de détection
    webMidiService.ts         Web MIDI + sustain
    libraryDb.ts              persistance IndexedDB
    pdfImportService.ts       rasterisation PDF
  utils/
    noteTimeline.ts           recherche binaire + curseur d'ordonnancement
    practiceEngine.ts         temps, mesures, boucles, jugements
    acousticPitchEngine.ts    DSP : Goertzel, FFT, détection polyphonique
    midiParser.ts             parseur MIDI binaire
    musicXmlParser.ts         parseur MusicXML
    omrEngine.ts              reconnaissance de partition sur photo
    solfege.ts                Do Ré Mi, disposition du clavier
    starterPieces.ts          morceaux fournis
```

---

## Tests

20 tests couvrent la notation, les signatures rythmiques, les jugements, les parseurs MIDI/MusicXML, l'OMR, le DSP polyphonique et l'ordonnancement (dont un test de régression qui prouve qu'une image d'animation de 900 ms ne fait perdre aucune note).

---

## Limites connues

- Le rendu sonore n'est pas testé automatiquement (pas de sortie audio en CI) ; la programmation des notes l'est.
- La détection micro reste sensible à l'acoustique de la pièce : la calibration est recommandée avant une séance.
- L'OMR sur photo est volontairement conservateur ; l'éditeur de retouche sert à corriger les cas difficiles.
- Interface pensée d'abord pour tablette en paysage ; en dessous de 400 px l'en-tête passe sur trois lignes.

---

## Crédits

Inspiré par [midee](https://github.com/aayushdutt/midee) (visualiseur MIDI navigateur). Interface, moteur audio et fonctionnalités d'apprentissage propres à ce projet.
