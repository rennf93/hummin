/**
 * GitHub cancels a job it finds no machine for, or leaves it queued, without running a step.
 * Returns the names of such macOS jobs, or none when anything else keeps the run from being green.
 */
export function macosJobsWithoutMachine(jobs) {
	const notGreen = jobs.filter((job) => job.conclusion !== "success");
	const neverRan = (job) => job.steps.length === 0 && (job.status === "queued" || job.conclusion === "cancelled");
	return notGreen.every((job) => job.name.includes("macos") && neverRan(job)) ? notGreen.map((job) => job.name) : [];
}
