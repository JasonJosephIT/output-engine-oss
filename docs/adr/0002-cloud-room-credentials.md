# Core keeps Claude's credentials on the campaign volume

Status: accepted (v1, 2026-10-15)

A cloud job room runs cloudroom-core with the campaign's network volume at `/workspace`. The engine
signs Core in with the user's `CLAUDE_CODE_OAUTH_TOKEN` (its sign-in call; the token is never in the
pod spec), and Core stores the resulting Claude credentials in its home on that volume, so they
outlive the room: every room of the campaign, now and later, can read them.

We accept this for v1: the volume belongs to one campaign of one user, its other secrets reach rooms
only as Runpod secret refs, and archiving a cloud campaign (with deleteVolume) deletes the volume and
the credentials with it. The cost is that anyone with access to the volume (the Runpod account, or a
pod mounting it) holds a working Claude sign-in until then. Revisit if campaigns are shared between
users or volumes are kept after archive.
