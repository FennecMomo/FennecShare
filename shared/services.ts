export const FEEDBACK_CATEGORIES = ['Problem', 'Suggestion', 'Experience', 'Other'] as const;
export const FEEDBACK_STATUSES = ['PendingReview', 'Accepted', 'Rejected', 'Completed', 'UserClosed'] as const;
export type FeedbackCategory = typeof FEEDBACK_CATEGORIES[number];
export type FeedbackStatus = typeof FEEDBACK_STATUSES[number];
export interface FeedbackAttachment {
    id: string;
    fileName: string;
    size: number;
    sha256: string;
}
export interface FeedbackInput {
    submissionId: string;
    slug: string;
    category: FeedbackCategory;
    title: string;
    body: string;
    reporterName?: string;
    appVersion?: string;
    osDescription?: string;
}
export interface FeedbackView extends FeedbackInput {
    id: string;
    status: FeedbackStatus;
    reply: string;
    rejectionReason: string;
    createdAt: string;
    updatedAt: string;
    attachments: FeedbackAttachment[];
}
export interface UpdateArtifact {
    fileName: string;
    size: number;
    sha256: string;
    url: string;
}
export interface DeltaArtifact extends UpdateArtifact {
    algorithm: 'fad1';
    fromVersion: string;
    baseSha256: string;
}
export interface UpdateManifest {
    schemaVersion: 1;
    project: string;
    platform: string;
    channel: string;
    version: string;
    notes: string;
    publishedAt: string;
    full: UpdateArtifact;
    deltas: DeltaArtifact[];
}
export interface UpdateRelease extends UpdateManifest {
    id: string;
    deltaStatus: string;
}
export interface ServiceConfig {
    acceptsFeedback: boolean;
    maxPatchRatio: number;
}
