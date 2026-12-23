import type { hero as HeroMessages } from '../en/hero'

export const hero = {
  badge: 'v0.2 disponible avec JEPA · Star sur GitHub',
  title: 'Entraînez des agents RL dans votre navigateur',
  subtitleBefore: 'IgnitionAI, c’est le ML-Agents de l’écosystème créatif JavaScript. Décrivez votre monde de jeu, appelez ',
  trainCode: 'env.train()',
  subtitleAfter: ', et déployez partout via ONNX. Sans Python, sans serveur, sans cluster GPU.',
  getStarted: 'Découvrir les Skills IA',
  quickStart: 'Démarrage rapide',
  starGithub: 'Star on GitHub',
  illustrationAlt: 'Illustration principale',
  copyCommand: 'Copier',
  copiedCommand: 'Copié',
  skillsHint: 'Agents de code IA :',
  skillsLink: 'npx skills add IgnitionAI/ignition',
} satisfies typeof HeroMessages
