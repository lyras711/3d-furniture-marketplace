# Home first — 2026-12-25

## Goal
Anyone can stand in their own home in about a minute, then change furniture and collect what they want to buy. Reference: the owner's screenshots of a start page with one sentence, image import with visible progress, and an editor with very few controls.

## What was wrong
- An empty grid and three steps came before anything worth looking at.
- Import produced loose wall fragments. Rooms often did not close, so furniture could not be placed.

## Decisions
- **Whole home, not one room.** Every entry (sentence, plan, photos, drawing) ends in closed, named rooms.
- **Rooms before walls.** The vision model returns room polygons and openings. Walls are derived, shared between rooms and snapped to the drawing.
- **One question at most.** Size is estimated from printed dimensions or doors; the user can correct the total m² afterwards.
- **On-device reading stays** as a private option and a fallback.
- **Commands are local rules**, so they are instant, free and predictable. Unknown text becomes a product search.
- **Furnishing never cheats.** Real sizes, normal placement checks, nothing added to the basket automatically.

## Known limits
- The Vertex path has not been run on real images. Gemini read 6 real plans and 8 photos correctly enough to edit; plans without dimensions still need the size confirmed.
- Photos need the AI service. A home rebuilt from photos is approximate.
- Real architect drawings need the AI service; on-device reading refuses them.
- One floor. Slanted walls need AI reading or drawing by hand.
- Most catalogue pieces are samples, some without a price. Purchases remain manual requests.
