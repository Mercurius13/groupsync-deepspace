/** Students join a section with the 6-character code their teacher shares. */

import { useState, type FormEvent } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { Button, Input, Label } from '@/components/ui'
import { callAction } from '@/lib/call-action'

export default function JoinPage() {
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const [code, setCode] = useState(params.get('code') ?? '')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const { sectionId } = await callAction<{ sectionId: string }>('section-join', { joinCode: code })
      navigate(`/sections/${sectionId}`)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not join')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="min-h-full text-foreground">
      <div className="mx-auto max-w-sm px-4 py-16 sm:px-6">
        <h1 className="text-2xl font-semibold tracking-tight">Join a section</h1>
        <p className="mt-2 text-sm text-muted-foreground">Enter the 6-character code from your teacher.</p>
        <form className="mt-6 space-y-3" onSubmit={submit}>
          <Label htmlFor="join-code">Join code</Label>
          <Input
            id="join-code"
            autoComplete="off"
            autoCapitalize="characters"
            className="font-mono uppercase tracking-widest"
            maxLength={9}
            value={code}
            onChange={(e) => setCode(e.target.value)}
            required
          />
          {error ? (
            <p role="alert" data-testid="join-error" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
          <Button type="submit" className="w-full" loading={busy}>
            Join
          </Button>
        </form>
      </div>
    </div>
  )
}
