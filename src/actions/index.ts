import type { ActionHandler } from 'deepspace/worker'
import type { Env } from '../../worker'

import { orgActions } from './org'
import { groupActions } from './groups'
import { peopleActions } from './people'
import { reportActions } from './reports'
import { feedbackActions } from './feedback'
import { inviteActions } from './invites'
import { orgManageActions } from './org-manage'

export const actions: Record<string, ActionHandler<Env>> = {
  ...orgActions,
  ...groupActions,
  ...peopleActions,
  ...reportActions,
  ...feedbackActions,
  ...inviteActions,
  ...orgManageActions,
}
