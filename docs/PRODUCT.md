# Product

**What.** An original, browser-based 3D exploration simulator of Seneca Polytechnic's Newnham Campus (Toronto), built from open geodata. Survival gameplay comes later. The look, code and assets are our own; nothing is copied from the reference site studied in research.

**Who builds it.** One software-engineering student, working with Claude Code and Codex. Every milestone must fit a few evenings and be checkable by a script.

**Players.** Seneca students and visitors on desktop browsers. The priority is Apple Silicon MacBooks (Safari and Chrome); Windows and Linux Chrome come second. Mobile is out of scope.

## Milestone 1: K/CITE exterior vertical slice

| Item | Scope |
|---|---|
| Area | The validated 7.5 ha slice envelope ([VALIDATION_REPORT §8](../research/VALIDATION_REPORT.md)) |
| Start | Surface parking lot OSM 231384816 |
| Goal | Reach a K/CITE entrance (OSM node 10223122908) |
| Movement | First-person walk and run, gravity, slopes, steps up to 0.35 m, no clipping through walls, fences or roofs |
| World | Lidar terrain; OSM footprints with lidar heights; tagged covered passages kept open; the HWC site as a fenced construction site; lidar trees; a sun and sky |
| Objective | "Walk to the CITE building": a distance readout, an arrival trigger, a completion card showing the time |
| Credits | An in-game attribution screen listing every data licence |

**Non-goals for milestone 1:** interiors, NPCs, AI, survival systems, audio beyond a footstep loop, saving, accounts, multiplayer, mobile, and full-campus streaming.

**Success:** a new player reaches K from the lot in under 5 minutes without guidance, at 60 fps on an M1 MacBook Air at 1440×900, with every acceptance check in [TEST_STRATEGY.md](TEST_STRATEGY.md) green.

**After milestone 1, planned narrowly (Phase 6A, 2026-12-30):** optional sign-in with Google that keeps one character per account across devices, with a private nickname ([AUTH.md](AUTH.md)). `accounts.entry` in `web/release/site.json` decides whether the game offers it; on since 2026-12-31. Play stays one click for everybody, and nothing is asked of a guest. Not included: school sign-in, passwords, friends, leaderboards, saved positions, new game modes.

**Later**, each needing its own spec:
- the full campus;
- façades checked against owner photos (every building has an exterior since D-24, partly estimated), and trees and objects checked on site (D-26, D-29);
- interiors, only after Seneca permission;
- survival framing (threat and goal still undecided, research R-13);
- a monster AI on a navmesh.
