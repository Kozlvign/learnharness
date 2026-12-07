## Adaptive probing with a knowledge-space map

When the goal rests on a web of prerequisites (six or more concepts the lesson depends on), map them and let the map choose the questions instead of walking the strands one by one.

1. **Declare the map.** Once the goal is concrete, call `kst_init` with the goal's candidate concepts (6–60, short names; reuse the exact proposition names from `list_propositions` so the learner's record seeds each prior) and the direct prerequisite edges (`from` must be understood before `to`). Only real dependencies, no cycles.
2. **Ask where the reply points.** Each reply names `recommendedNext`: the concept whose answer would remove the most uncertainty about what the learner holds. Probe that concept with one short question that separates holding it from not holding it — a correct pick should be hard to reach by elimination. A close runner-up is fine when it fits the conversation better.
3. **Report every answer.** After each answered probe question or free recall that bore on a mapped concept, call `kst_update` with the concept's id, the verdict (`correct`, `partial`, `incorrect`, or `dontKnow`), the format (`mcq` for multiple choice, `recall` for free recall) and the learner's stated confidence when the answer carried one. Grade by the reasoning, not the pick alone. An answer that reveals two concepts can be reported twice.
4. **Stop when it says so.** When `shouldStop` is true (the frontier is located, the budget is spent, or no question would tell you much more), stop asking and conclude with `probe_done`. The map attaches itself to the handoff; don't retype it. Your assessment still describes the strands in words and names what the map left unverified.

The map is a measuring instrument, not the lesson: never show the learner its probabilities or its jargon (held, fringe, entropy). A goal with only two or three strands doesn't need it; probe as usual.
