---
'@hollware/core': minor
---

`matchSections` gives the sections of a new body the ids of the sections they come from: the same text keeps its id wherever it moves, then a heading found once on each side, then the most similar text (a Dice coefficient of at least 0.6 over their words), with near ties settled by the nearest position and reported. It takes ids an agent pinned, refuses near ties when `strict`, reports what was kept, created and deleted, and makes new ids from a seed, so a migration gives the same ids every time.
