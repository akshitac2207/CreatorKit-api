// The user fields safe to send to clients (never the password hash).
export function publicUser(user) {
  return {
    id: user.id,
    email: user.email,
    niche: user.niche,
    goal: user.goal,
    platforms: user.platforms,
  };
}
