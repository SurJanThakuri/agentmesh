// Opens a series of new databases, each at the same moment as its sibling processes.
import { openStorage } from "@agentmesh-dev/storage";

const [prefix = "", startAt = "", rounds = ""] = process.argv.slice(2);
const INTERVAL_MS = 60;

for (let round = 0; round < Number(rounds); round++) {
  const openAt = Number(startAt) + round * INTERVAL_MS;
  await new Promise((resolve) => setTimeout(resolve, openAt - Date.now() - 15));
  // Timers are too coarse to make the processes collide, so spin for the last few milliseconds.
  while (Date.now() < openAt);
  await openStorage(`${prefix}-${String(round)}`).close();
}
