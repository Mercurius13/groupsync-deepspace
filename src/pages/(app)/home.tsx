/**
 * /home is the platform's post-sign-in landing (see src/server/http-routes.ts).
 * GroupSync's default page is the profile, so it just forwards there.
 */
import { Navigate } from 'react-router-dom'

export default function HomePage() {
  return <Navigate to="/profile" replace />
}
