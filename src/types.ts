// File State: 0 = Clean (无未裁决修改), 1 = Pending (有待裁决修改)
export type FileStateValue = 0 | 1;

export interface FileState {
	filePath: string;
	state: FileStateValue;
	originalFile: string | null;
}

export interface ToolEditEvent {
	type: 'TOOL_EDIT';
	filePath: string;
	originalFile: string | null;
	timestamp: string;
}

export interface LogEntry {
	tool_name: string;
	tool_response: {
		filePath: string;
		originalFile: string | null;
		[key: string]: unknown;
	};
	tool_use_id: string;
	timestamp: string;
	[key: string]: unknown;
}