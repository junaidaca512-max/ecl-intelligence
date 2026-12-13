export type Membership = {
  tenant_id: string;
  tenant_name: string;
  kind: string;
  role: "org_admin" | "member";
  status: string;
  admins_see_all_clients: boolean;
  min_distinct_signoffs: number;
};

export type MyEngagement = {
  engagement_id: string;
  engagement_name: string;
  client_id: string;
  client_name: string;
  tenant_id: string;
  roles: string[];
};

export type Me = {
  id: string;
  email: string | null;
  aal: string;
  mfa: boolean;
  profile: { full_name: string; job_title: string | null } | null;
  memberships: Membership[];
  engagements: MyEngagement[];
};

export type Client = {
  id: string;
  tenant_id: string;
  name: string;
  environments: string[];
  status: string;
  has_access?: boolean;
  can_manage?: boolean;
  entity_count?: number;
  engagement_count?: number;
  entities?: Entity[];
  engagements?: Engagement[];
};

export type Entity = {
  id: string;
  client_id: string;
  legal_name: string;
  registration_id: string | null;
  jurisdiction: string;
  functional_currency: string;
  fiscal_year_end_month: number;
  parent_entity_id: string | null;
  status: string;
};

export type Engagement = {
  id: string;
  tenant_id: string;
  client_id: string;
  client_name?: string;
  name: string;
  type: string;
  environment: string;
  starts_on: string | null;
  ends_on: string | null;
  status: string;
  my_roles?: string[];
  can_manage?: boolean;
  members?: { user_id: string; role: string; full_name: string; job_title: string | null; removed_at: string | null }[];
  periods?: Period[];
};

export type Period = {
  id: string;
  client_id: string;
  entity_id: string;
  engagement_id: string;
  label: string;
  period_start: string;
  reporting_date: string;
  status: "open" | "locked" | "closed";
  entity_name?: string;
  engagement_name?: string;
  client_name?: string;
  standards_label?: string;
  comparative_period_id: string | null;
  comparative_label?: string | null;
  standards_version_id: string;
  latest_review_status?: string | null;
  functional_currency?: string;
  locked_at?: string | null;
  closed_at?: string | null;
  reviews?: ReviewSummary[];
  my_roles?: string[];
};

export type ReviewSummary = {
  id: string;
  object_type: string;
  object_version: number;
  title: string;
  status: string;
  submitted_at: string | null;
  approved_at: string | null;
  created_at: string;
};

export type ReviewItem = ReviewSummary & {
  client_id: string;
  client_name: string;
  engagement_id: string;
  engagement_name: string;
  period_id: string | null;
  period_label: string | null;
  object_id: string;
  preparer_id: string;
  reviewer_id: string | null;
  approver_id: string | null;
  preparer_name: string | null;
  reviewer_name: string | null;
  approver_name: string | null;
  reviewed_at: string | null;
  content_sha256: string | null;
  content: unknown;
  closed_reason: string | null;
  events?: { from_status: string | null; to_status: string; reason: string | null; at: string; actor_name: string }[];
  comments?: Comment[];
  reviewer_candidates?: { user_id: string; full_name: string }[];
  my_roles?: string[];
  actions?: string[];
  min_distinct_signoffs?: number;
};

export type Comment = {
  id: string;
  parent_id: string | null;
  kind: "comment" | "query" | "response";
  body: string;
  author_id: string;
  author_name: string;
  created_at: string;
  resolved_at: string | null;
  resolved_by_name: string | null;
};

export type Evidence = {
  id: string;
  engagement_id: string;
  period_id: string | null;
  period_label: string | null;
  original_filename: string;
  content_type: string | null;
  sha256: string;
  size_bytes: number;
  purpose: string;
  description: string | null;
  uploaded_at: string;
  uploaded_by_name: string;
};

export const ROLE_LABELS: Record<string, string> = {
  manager: "Engagement manager",
  preparer: "Preparer",
  reviewer: "Reviewer",
  approver: "Approver",
  model_validator: "Model validator",
  auditor_readonly: "Auditor (read-only)",
  client_viewer: "Client viewer",
};

export const ENGAGEMENT_TYPES: Record<string, string> = {
  internal_ecl: "Internal ECL",
  external_audit: "External audit",
  internal_audit: "Internal audit",
  advisory: "Advisory",
};

export const TENANT_KINDS: Record<string, string> = {
  corporate: "Corporate",
  bank_fi: "Bank or financial institution",
  audit_firm: "Audit firm",
  advisory_firm: "Advisory firm",
};

export const REVIEW_TYPES: Record<string, string> = {
  period_lock: "Lock period",
  period_reopen: "Reopen period",
  period_close: "Close period",
};
