/** The public projection shared by the tool adapters and the worklist service. No session IDs. */
export type Status = "pending" | "in_progress" | "completed" | "cancelled";
export type AgentFilter = "self" | "all" | string[];
export interface ListOptions {
	assignee?: AgentFilter;
	createdBy?: AgentFilter;
	status?: Status | "open" | "blocked" | "all";
	query?: string;
	limit?: number;
	cursor?: string;
}
export interface CreateOptions {
	subject: string;
	timer?: string | null;
	description?: string;
	assignee?: string;
	blockedBy?: number[];
}
export interface UpdateOptions {
	taskId: number;
	timer?: string | null;
	subject?: string;
	description?: string;
	assignee?: string;
	status?: Status;
	result?: string;
	addBlockedBy?: number[];
	removeBlockedBy?: number[];
}
export interface Person {
	name: string;
	agentId?: string;
	alias?: string;
	isSelf?: true;
}
export interface TaskSummary {
	id: number;
	subject: string;
	status: Status;
	unresolvedBlockers?: number[];
	assignee?: Person;
}
export interface TaskDetail extends TaskSummary {
	assignee: Person;
	createdBy: Person;
	createdAt: string;
	timer: string | null;
	nextReminderAt?: string;
	description?: string;
	startedAt?: string;
	completedAt?: string;
	completedBy?: Person;
	cancelledAt?: string;
	cancelledBy?: Person;
	result?: string;
	blockedBy?: number[];
	blocks?: number[];
	history?: Record<string, unknown>[];
}
export interface Change {
	id: number;
	notificationsQueued?: number;
	/** Transaction-time context in Pi's tool details, not in the model's receipt. */
	taskSnapshot?: {
		subject: string;
		status: Status;
		previousStatus?: Status;
		/** The reminder this call set, if any. */
		timer?: string | null;
		previousTimer?: string | null;
		assignee: string;
		description?: string;
		blockedBy?: number[];
	};
}
export interface Worklist {
	create(options: CreateOptions): Promise<Change>;
	update(options: UpdateOptions): Promise<Change>;
	get(taskId: number, history?: boolean): Promise<TaskDetail>;
	list(options?: ListOptions): Promise<{ tasks: TaskSummary[]; cursor?: string }>;
}
