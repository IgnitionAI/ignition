import { nav } from './nav'
import { footer } from './footer'
import { hero } from './hero'
import { clients } from './clients'
import { story } from './story'
import { features } from './features'
import { features02 } from './features-02'
import { cta } from './cta'
import { customers } from './customers'
import { team } from './team'
import { demos } from './demos'
import { demoCatalog } from './demo-catalog'
import { playground } from './playground'
import { quickstart } from './quickstart'
import { skills } from './skills'
import { pricing } from './pricing'
import { changelog } from './changelog'
import { blog } from './blog'

// Les paires fr/*.ts font `satisfies typeof enXxx` : toute divergence de
// structure ou de clé est une erreur de compilation (parité fr/en garantie).
const en = {
  nav,
  footer,
  hero,
  clients,
  story,
  features,
  features02,
  cta,
  customers,
  team,
  demos,
  demoCatalog,
  playground,
  quickstart,
  skills,
  pricing,
  changelog,
  blog,
}

export type Messages = typeof en
export default en
