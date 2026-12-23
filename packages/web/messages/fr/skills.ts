import type { skills as SkillsMessages } from '../en/skills'

export const skills = {
  eyebrow: 'Skills Agents IA',
  title: 'Conçu pour les agents de code IA',
  description:
    'Installez 10 guides SKILL.md officiels pour que votre assistant IA utilise l’API exacte d’IgnitionAI (DQN, PPO, Q-Table et JEPA), sépare l’entraînement de l’inférence et mesure sur plusieurs seeds.',
  commandLabel: 'Installer partout (sans cloner le dépôt)',
  copy: 'Copier',
  copied: 'Copié',
  worksWith:
    'Compatible avec Claude Code, Codex, Cursor, Windsurf, Antigravity, GitHub Copilot et tout outil Agent Skills.',
  showcaseTitle: 'Environnement 3D × Claude · Gemini · Codex',
  showcasePlay: 'Lire',
  showcasePause: 'Pause',
  showcasePlayAria: 'Lire la vidéo de démonstration des skills',
  showcasePauseAria: 'Mettre en pause la vidéo de démonstration des skills',
  showcaseCaptionBefore: 'Claude, Gemini et Codex exécutant les skills IgnitionAI (',
  showcaseCaptionAfter: ') en direct sur un environnement RL 3D.',
  showcaseCaptionSkills: [
    'ignition-create-env',
    'ignition-train',
    'ignition-evaluate',
    'ignition-export-onnx',
  ],
  installTabsAria: 'Méthodes d’installation des skills',
  installModes: [
    {
      id: 'npx',
      label: 'npx skills add',
      prefix: '$',
      command: 'npx skills add IgnitionAI/ignition',
      hint: 'Installe les 10 skills globalement ou par projet, sans cloner le dépôt.',
    },
    {
      id: 'local',
      label: 'Clone local',
      prefix: '$',
      command: 'pnpm run skills:install -- --target all',
      hint: 'Depuis un dépôt cloné. Supporte --target claude|agents|cursor|all et --dry-run.',
    },
    {
      id: 'llms',
      label: 'llms.txt',
      prefix: 'URL',
      command: 'https://ignitionai.dev/llms.txt',
      hint: 'Donnez à tout chat LLM ou agent le résumé de l’API et l’index complet en une URL.',
    },
  ],
  filterAria: 'Filtrer les skills par étape du workflow',
  filterAll: 'Tous (10)',
  stages: [
    {
      id: 'setup',
      number: '01',
      label: 'Setup & Env',
      summary: 'Installer les paquets, valider vos environnements et structurer la récompense.',
      skillIds: ['ignition-quickstart', 'ignition-create-env', 'ignition-reward-shaping'],
    },
    {
      id: 'train',
      number: '02',
      label: 'Train & Debug',
      summary: 'Choisir l’algorithme, bâtir des modèles du monde JEPA et corriger les runs instables.',
      skillIds: ['ignition-train', 'ignition-jepa', 'ignition-train-infer-split', 'ignition-debug-training'],
    },
    {
      id: 'deploy',
      number: '03',
      label: 'Éval & Déploiement',
      summary: 'Évaluer sur plusieurs seeds, sauvegarder et exporter vers ONNX.',
      skillIds: ['ignition-evaluate', 'ignition-save-load', 'ignition-export-onnx'],
    },
  ],
  readGuide: 'Lire le guide complet',
  llmsTxt: 'Ouvrir llms.txt',
  githubFolder: 'Voir sur GitHub',
  items: [
    {
      id: 'ignition-quickstart',
      label: 'Démarrage & Routage',
      summary: 'Installer les paquets, lancer CartPole, arrêter la boucle et choisir la suite.',
    },
    {
      id: 'ignition-create-env',
      label: 'TrainingEnv sur mesure',
      summary: 'Écrire et valider un env discret, continu ou multidiscret (terminated/truncated).',
    },
    {
      id: 'ignition-train',
      label: 'Entraîner (DQN / PPO / Q-Table)',
      summary: 'Choisir l’algorithme, surcharger les défauts et borner l’entraînement.',
    },
    {
      id: 'ignition-train-infer-split',
      label: 'Séparer Train / Infer',
      summary: 'Isoler l’inférence greedy et garder le rendu React Three Fiber fluide.',
    },
    {
      id: 'ignition-reward-shaping',
      label: 'Reward Shaping',
      summary: 'Envelopper la récompense sans changer la physique ni masquer le vrai objectif.',
    },
    {
      id: 'ignition-debug-training',
      label: 'Déboguer un run',
      summary: 'Diagnostiquer récompense plate, NaN, observations non normalisées et fuites TF.js.',
    },
    {
      id: 'ignition-evaluate',
      label: 'Évaluer sur seeds',
      summary: 'Mesurer une politique figée sur plusieurs seeds face à une baseline aléatoire.',
    },
    {
      id: 'ignition-save-load',
      label: 'Sauvegarder & Charger',
      summary: 'Versionner et restaurer via LocalStorage, IndexedDB ou Hugging Face.',
    },
    {
      id: 'ignition-export-onnx',
      label: 'Exporter en ONNX',
      summary: 'Convertir une politique TF.js vers .onnx pour OnnxAgent ou Unity Sentis.',
    },
    {
      id: 'ignition-jepa',
      label: 'Modèle du monde JEPA',
      summary: 'Construire, valider, quantifier (Float16/Int8) et planifier en MPC sans TF.js.',
    },
  ],
} satisfies typeof SkillsMessages
