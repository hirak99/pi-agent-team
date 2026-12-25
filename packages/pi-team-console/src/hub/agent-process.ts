import { readlinkSync, realpathSync } from "node:fs";

/** Whether an agent's recorded Pi process is still there, as far as this host can tell. */
export function agentProcessRunning(pid: number | undefined, cwd: string): boolean {
	if (!pid || pid <= 1) return false;
	try {
		process.kill(pid, 0);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "EPERM") return false;
	}
	try {
		// A process ID reused by something else is normally working somewhere else.
		return readlinkSync(`/proc/${pid}/cwd`) === realpathSync(cwd);
	} catch {
		return true; // No /proc, or not ours to read: assume it is the agent.
	}
}
