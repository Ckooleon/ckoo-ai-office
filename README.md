# CKOO AI OFFICE · Phase 01 · Directable Edition v4

**Live preview:** https://ckooleon.github.io/ckoo-ai-office/  
**Previous living-loop edition (v3):** https://ckooleon.github.io/ckoo-ai-office/v3/

A warm miniature office rendered with Blender / Cycles. The v4 edition is an interactive 2.5D office: the five members are independent characters, and you can tell them what to do.

- Click a member pin → open the member card.
- Commands in the card: **Go to meeting · sit**, **Back to desk · sit**, **Tea break**, **Stand up**, **Free walk (click the floor)**, **Stop**.
- Members route on a 94 × 70 navigation grid, avoid each other, use the sliding glass doors, and sit down / stand up at the meeting chairs and desks.
- Depth-sorted furniture cut-outs (lounge, tea bar and plants) keep walkers behind sofas, bookshelves and counters instead of floating through them.
- Opening any card pauses the simulation; closing it resumes.
- `?clean=1` hides the UI for clean stills.

This is still not realtime 3D and not a task system. The scene, doors, seated poses and furniture layers are pre-rendered from the same Cycles camera; the page composes and animates them in 2.5D. There is deliberately no fixed auto-loop in v4 — the members wait for your commands.

The repository hosts the static web edition. The full delivery package — previews, documentation, Blender scene, render scripts and source data — stays in the local delivery folder.

The v3 archive at `/v3/` is the previous automatic loop: five members walk from their desks to a meeting, then to the tea corner, about 34 seconds per cycle.
