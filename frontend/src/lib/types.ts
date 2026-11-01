/** Shapes of the data exchanged with the backend API. */
export interface User {
  id: string;
  email: string;
  name: string;
  avatar: string | null;
}

export type EmailStatus = "scheduled" | "sending" | "sent" | "failed";

export interface EmailItem {
  id: string;
  recipient: string;
  subject: string;
  scheduledAt: string;
  sentAt: string | null;
  status: EmailStatus;
  error: string | null;
  body: string;
  previewUrl: string | null;
  sender: string;
}

export interface EmailPage {
  items: EmailItem[];
  total: number;
  page: number;
  pageSize: number;
}

export interface ScheduleRequest {
  subject: string;
  body: string;
  recipients: string[];
  startTime: string;
  delayBetweenSeconds: number;
  hourlyLimit: number;
  senderId?: string;
}

export interface Sender {
  id: string;
  email: string;
}

export interface Counts {
  scheduled: number;
  sent: number;
}

export interface ScheduleResult {
  scheduled: number;
  hourlyLimit: number;
  skipped: number;
  firstSendAt: string;
  lastSendAt: string;
}

export interface SlackStatus {
  configured: boolean;
  connected: boolean;
  channel: string | null;
  team: string | null;
}

export type View = "scheduled" | "sent";

export interface AppConfig {
  maxEmailsPerHourPerSender: number;
  minDelayBetweenEmailsMs: number;
  workerConcurrency: number;
}
