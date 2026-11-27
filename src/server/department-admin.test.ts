import { describe, expect, it } from 'vitest'
import { isDepartmentAdmin } from './department-admin'

describe('isDepartmentAdmin', () => {
  it('is the app owner and nobody else', () => {
    expect(isDepartmentAdmin({ OWNER_USER_ID: 'jason' }, 'jason')).toBe(true)
    expect(isDepartmentAdmin({ OWNER_USER_ID: 'jason' }, 'promoted-admin')).toBe(false)
  })

  it('fails closed when the owner is unset', () => {
    expect(isDepartmentAdmin({}, '')).toBe(false)
    expect(isDepartmentAdmin({ OWNER_USER_ID: '' }, '')).toBe(false)
  })
})
