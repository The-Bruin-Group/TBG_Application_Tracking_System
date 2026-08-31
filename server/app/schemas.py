"""Request/response models.

These mirror `ApplicationSubmissionPayload` and `Application` in
client/src/api/applications.ts, and the enum value sets in db/schema.sql. Keeping
the Literal sets identical to the Postgres enums means an invalid value is
rejected at the edge (422) instead of surfacing as a database error mid-write.

Every string is length-capped and every list item-capped: without caps a single
request could carry megabytes of essay text or millions of array elements and
exhaust memory/CPU before the DB is ever touched (a cheap DoS). Caps are generous
relative to real applications but finite.
"""

from __future__ import annotations

import json
import uuid
from typing import Literal, Self

from pydantic import BaseModel, ConfigDict, EmailStr, Field, field_validator, model_validator

# --- Enum value sets — must match db/schema.sql exactly --------------------------

Standing = Literal["freshman", "sophomore", "junior", "senior"]
GpaType = Literal["high_school", "college"]
HearAbout = Literal["friend", "tbg_event", "eaf", "social_media", "other"]
Gender = Literal["woman", "man", "nonbinary", "self_described", "undisclosed"]
RaceEthnicity = Literal[
    "asian",
    "black",
    "hispanic_latino",
    "mena",
    "native_american",
    "pacific_islander",
    "white",
    "undisclosed",
]
FirstGen = Literal["yes", "no", "undisclosed"]
School = Literal[
    "letters_science",
    "engineering",
    "arts_architecture",
    "music",
    "theater_film",
    "nursing",
    "undisclosed",
]
Stage = Literal["application", "coffee_chat", "group_showcase", "final_round", "decision"]
AttendanceStage = Literal["coffee_chat", "group_showcase"]
ApplicationStatus = Literal["in_progress", "advanced", "accepted", "rejected", "withdrawn"]
Role = Literal["admin", "member", "applicant"]
StaffRole = Literal["admin", "member"]
# DB enum is named `pairwise_reason` (the column reason_tags is pairwise_reason[]).
PairwiseReason = Literal["resume", "why_tbg", "why_consulting", "overall"]

# --- Caps -----------------------------------------------------------------------
# An essay answer: ~3,000+ words is far past any real prompt, still finite.
MAX_ANSWER_CHARS = 20_000
MAX_NAME = 100
MAX_FILENAME = 255
MAX_STORAGE_PATH = 1024
MAX_RESPONSES = 100
MAX_HEAR_ABOUT = 10
MAX_RACE = 10
# Review jsonb caps (scores/note_fields are unbounded in the DB otherwise).
MAX_JSON_KEYS = 50
MAX_JSON_KEY_LEN = 100
MAX_NOTE_FIELD_CHARS = 5000
MAX_NOTES_CHARS = 5000
MAX_REASON_TAGS = 10


def _valid_uuid(v: str) -> str:
    # Raises ValueError -> 422, instead of letting a malformed id reach Postgres as a 500.
    uuid.UUID(v)
    return v


# --- Auth -----------------------------------------------------------------------


class User(BaseModel):
    """The verified principal, plus the claims needed to reconstruct the request's
    JWT context for RLS impersonation on the DB side."""

    id: str
    role: str | None = None
    email: str | None = None
    aud: str | None = None
    exp: int | None = None

    def pg_claims(self) -> str:
        """JSON claims blob for `set_config('request.jwt.claims', …)`. Role is pinned
        to 'authenticated' — the Postgres role we SET LOCAL ROLE to — regardless of
        any client-supplied role claim."""
        return json.dumps(
            {
                "sub": self.id,
                "role": "authenticated",
                "email": self.email,
                "aud": self.aud or "authenticated",
                "exp": self.exp,
            }
        )


# --- Request payload ------------------------------------------------------------


class ResponseIn(BaseModel):
    prompt_id: str = Field(max_length=36)
    prompt: str | None = Field(default=None, max_length=2000)
    answer: str = Field(default="", max_length=MAX_ANSWER_CHARS)

    @field_validator("prompt_id")
    @classmethod
    def _check_prompt_id(cls, v: str) -> str:
        return _valid_uuid(v)


class DemographicsIn(BaseModel):
    gender: Gender | None = None
    race_ethnicity: list[RaceEthnicity] | None = Field(default=None, max_length=MAX_RACE)
    first_gen: FirstGen | None = None
    school: School | None = None


class ApplicationSubmissionPayload(BaseModel):
    # `id` is accepted for parity with the client type but ignored on create.
    id: str | None = Field(default=None, max_length=36)
    cycle_id: str = Field(max_length=36)
    applicant_id: str = Field(max_length=36)
    first_name: str = Field(min_length=1, max_length=MAX_NAME)
    middle_name: str | None = Field(default=None, max_length=MAX_NAME)
    last_name: str = Field(min_length=1, max_length=MAX_NAME)
    email: EmailStr = Field(max_length=254)
    phone: str | None = Field(default=None, max_length=40)
    grad_year: int = Field(ge=2000, le=2100)
    standing: Standing
    majors: str = Field(min_length=1, max_length=200)
    minor: str | None = Field(default=None, max_length=200)
    gpa: float
    gpa_type: GpaType
    hear_about: list[HearAbout] = Field(default_factory=list, max_length=MAX_HEAR_ABOUT)
    additional_comments: str | None = Field(default=None, max_length=5000)
    responses: list[ResponseIn] = Field(default_factory=list, max_length=MAX_RESPONSES)
    resume_filename: str | None = Field(default=None, max_length=MAX_FILENAME)
    resume_url: str | None = Field(default=None, max_length=MAX_STORAGE_PATH)
    name_blocked_resume_filename: str | None = Field(default=None, max_length=MAX_FILENAME)
    name_blocked_resume_url: str | None = Field(default=None, max_length=MAX_STORAGE_PATH)
    headshot_filename: str | None = Field(default=None, max_length=MAX_FILENAME)
    demographics: DemographicsIn | None = None

    @field_validator("cycle_id", "applicant_id")
    @classmethod
    def _check_ids(cls, v: str) -> str:
        return _valid_uuid(v)

    @field_validator("gpa")
    @classmethod
    def _gpa_in_range(cls, v: float) -> float:
        # Matches the applications_gpa check constraint (0 <= gpa <= 4.30).
        if v < 0 or v > 4.30:
            raise ValueError("gpa must be between 0 and 4.30")
        return v


_REQUIRED_PATCH_FIELDS = {
    "first_name",
    "last_name",
    "email",
    "grad_year",
    "majors",
    "gpa",
    "gpa_type",
}


class ApplicationUpdatePayload(BaseModel):
    """Partial edit (PATCH). Every field optional; only fields actually sent (see
    model_fields_set) are written. `standing` is accepted solely so the service can
    enforce the post-submission standing lock — it is never written. No cycle_id /
    applicant_id / stage / status here (the target is the path id, scoped by RLS)."""

    first_name: str | None = Field(default=None, min_length=1, max_length=MAX_NAME)
    middle_name: str | None = Field(default=None, max_length=MAX_NAME)
    last_name: str | None = Field(default=None, min_length=1, max_length=MAX_NAME)
    email: EmailStr | None = Field(default=None, max_length=254)
    phone: str | None = Field(default=None, max_length=40)
    grad_year: int | None = Field(default=None, ge=2000, le=2100)
    standing: Standing | None = None
    majors: str | None = Field(default=None, min_length=1, max_length=200)
    minor: str | None = Field(default=None, max_length=200)
    gpa: float | None = None
    gpa_type: GpaType | None = None
    hear_about: list[HearAbout] | None = Field(default=None, max_length=MAX_HEAR_ABOUT)
    additional_comments: str | None = Field(default=None, max_length=5000)
    responses: list[ResponseIn] | None = Field(default=None, max_length=MAX_RESPONSES)
    resume_filename: str | None = Field(default=None, max_length=MAX_FILENAME)
    resume_url: str | None = Field(default=None, max_length=MAX_STORAGE_PATH)
    name_blocked_resume_filename: str | None = Field(default=None, max_length=MAX_FILENAME)
    name_blocked_resume_url: str | None = Field(default=None, max_length=MAX_STORAGE_PATH)
    headshot_filename: str | None = Field(default=None, max_length=MAX_FILENAME)
    demographics: DemographicsIn | None = None

    @model_validator(mode="after")
    def _check_required_fields_not_null(self) -> Self:
        for field_name in _REQUIRED_PATCH_FIELDS:
            if field_name in self.model_fields_set and getattr(self, field_name) is None:
                raise ValueError(f"{field_name} cannot be null")
        return self

    @field_validator("first_name", "last_name", "majors")
    @classmethod
    def _strip_and_check_non_empty(cls, v: str | None) -> str | None:
        if v is not None and not v.strip():
            raise ValueError("cannot be empty or whitespace only")
        return v

    @field_validator("gpa")
    @classmethod
    def _gpa_in_range(cls, v: float | None) -> float | None:
        if v is not None and (v < 0 or v > 4.30):
            raise ValueError("gpa must be between 0 and 4.30")
        return v


# --- Response model (mirrors the TS `Application` shape createApplication returns) -


class StatusUpdatePayload(BaseModel):
    """Body for the admin setStatus endpoint. `status` is validated against the
    application_status enum (invalid -> 422)."""

    status: ApplicationStatus


class StageStatusOut(BaseModel):
    """Resulting stage/status returned by the admin advance/status endpoints."""

    stage: Stage
    status: ApplicationStatus


class EssayResponseOut(BaseModel):
    prompt_id: str
    prompt: str
    answer: str


class ApplicationOut(BaseModel):
    id: str
    applicant_id: str
    full_name: str
    first_name: str
    middle_name: str | None = None
    last_name: str
    email: str
    phone: str | None = None
    grad_year: int
    standing: Standing
    major: str
    majors: str
    minor: str | None = None
    gpa: float
    gpa_type: GpaType
    hear_about: list[HearAbout] = Field(default_factory=list)
    submitted_at: str | None = None
    stage: Stage
    status: ApplicationStatus
    resume_url: str = ""
    resume_filename: str = ""
    name_blocked_resume_url: str = ""
    name_blocked_resume_filename: str = ""
    headshot_filename: str = ""
    responses: list[EssayResponseOut] = Field(default_factory=list)
    assigned_reviewer_ids: list[str] = Field(default_factory=list)


# --- Reviews (member write path, Slice 4) ---------------------------------------


def _check_json_keys(d: dict) -> None:
    if len(d) > MAX_JSON_KEYS:
        raise ValueError(f"too many keys (max {MAX_JSON_KEYS})")
    for k in d:
        if len(k) > MAX_JSON_KEY_LEN:
            raise ValueError("key too long")


class ReviewSavePayload(BaseModel):
    # The client sends camelCase; accept that (and snake_case, for tests).
    model_config = ConfigDict(populate_by_name=True)

    application_id: str = Field(alias="applicationId", max_length=36)
    # Vestigial: kept for call-site compatibility but IGNORED — the server sources
    # reviewer_id from auth.uid(), never from the client.
    reviewer_id: str | None = Field(default=None, alias="reviewerId", max_length=36)
    stage: Stage
    scores: dict[str, int | None] = Field(default_factory=dict)
    note_fields: dict[str, str] = Field(default_factory=dict, alias="noteFields")
    submit: bool = False

    @field_validator("application_id")
    @classmethod
    def _valid_app_id(cls, v: str) -> str:
        return _valid_uuid(v)

    @field_validator("scores", mode="before")
    @classmethod
    def _check_scores(cls, v: dict) -> dict:
        if not isinstance(v, dict):
            raise ValueError("scores must be an object")
        _check_json_keys(v)
        for value in v.values():
            # DB enforces integers 1-5 or null; reject at the edge for a clean 422.
            if value is not None:
                if isinstance(value, bool) or not isinstance(value, int) or value < 1 or value > 5:
                    raise ValueError("each score must be an integer 1-5 or null")
        return v

    @field_validator("note_fields")
    @classmethod
    def _check_notes(cls, v: dict) -> dict:
        _check_json_keys(v)
        for value in v.values():
            if len(value) > MAX_NOTE_FIELD_CHARS:
                raise ValueError(f"note field too long (max {MAX_NOTE_FIELD_CHARS})")
        return v


class ReviewOut(BaseModel):
    id: str
    application_id: str
    reviewer_id: str
    stage: Stage
    scores: dict[str, int | None] = Field(default_factory=dict)
    note_fields: dict[str, str] = Field(default_factory=dict)
    submitted_at: str | None = None


# --- Pairwise comparison submit (member write path, Slice 4) ---------------------


class PairwiseSubmitPayload(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    winner_application_id: str = Field(alias="winnerApplicationId", max_length=36)
    reason_tags: list[PairwiseReason] = Field(
        default_factory=list, alias="reasonTags", max_length=MAX_REASON_TAGS
    )
    notes: str = Field(default="", max_length=MAX_NOTES_CHARS)

    @field_validator("winner_application_id")
    @classmethod
    def _valid_winner(cls, v: str) -> str:
        return _valid_uuid(v)


class PairwiseSubmitOut(BaseModel):
    id: str
    winner_application_id: str
    submitted_at: str | None = None


# --- Attendance (admin/member write path, Slice 5) ---------------------


class AttendanceCheckInPayload(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    cycle_id: str = Field(alias="cycleId", max_length=36)
    application_id: str = Field(alias="applicationId", max_length=36)
    stage: AttendanceStage

    @field_validator("cycle_id", "application_id")
    @classmethod
    def _valid_uuid_fields(cls, v: str) -> str:
        return _valid_uuid(v)


class AttendanceUndoPayload(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    application_id: str = Field(alias="applicationId", max_length=36)
    stage: AttendanceStage

    @field_validator("application_id")
    @classmethod
    def _valid_app_id(cls, v: str) -> str:
        return _valid_uuid(v)


# --- Referrals (admin/member write path, Slice 5) ---------------------


class ReferralSavePayload(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    cycle_id: str = Field(alias="cycleId", max_length=36)
    application_id: str = Field(alias="applicationId", max_length=36)
    body: str = Field(max_length=5000)

    @field_validator("cycle_id", "application_id")
    @classmethod
    def _valid_uuid_fields(cls, v: str) -> str:
        return _valid_uuid(v)

    @field_validator("body", mode="before")
    @classmethod
    def _strip_and_check_non_empty(cls, v: str) -> str:
        if isinstance(v, str):
            v = v.strip()
            if not v:
                raise ValueError("cannot be empty or whitespace only")
        return v


class ReferralOut(BaseModel):
    id: str
    cycle_id: str
    application_id: str
    author_id: str
    body: str
    created_at: str | None = None
    updated_at: str | None = None


# --- Team (admin write path, Slice 5) ---------------------


class TeamInvitePayload(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    email: EmailStr
    role: StaffRole
    full_name: str = Field(alias="fullName", max_length=100)


class TeamSetRolePayload(BaseModel):
    role: StaffRole


# --- Pairwise assignments bulk insert (admin write path, Slice 6) -----------------

ApplicantPool = Literal["freshman", "sophomore_plus"]


class PairwiseAssignmentCreate(BaseModel):
    cycle_id: uuid.UUID
    reviewer_id: uuid.UUID
    pool: ApplicantPool
    application_a_id: uuid.UUID
    application_b_id: uuid.UUID

    @model_validator(mode="after")
    def sort_applications(self) -> Self:
        if self.application_a_id == self.application_b_id:
            raise ValueError("application_a_id and application_b_id cannot be the same")
        if self.application_a_id > self.application_b_id:
            # Swap so application_a_id is strictly less than application_b_id
            temp = self.application_a_id
            self.application_a_id = self.application_b_id
            self.application_b_id = temp
        return self


class PairwiseAssignmentsPayload(BaseModel):
    assignments: list[PairwiseAssignmentCreate]


class PairwiseAssignmentsOut(BaseModel):
    success: bool
    inserted: int


# --- Deliberation (admin write path, Slice 8) ---------------------


class DeliberationAdvancePayload(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    app_ids: list[str] = Field(alias="appIds")
    target_stage: Stage = Field(alias="targetStage")

    @field_validator("app_ids")
    @classmethod
    def _valid_uuid_list(cls, v: list[str]) -> list[str]:
        for item in v:
            _valid_uuid(item)
        return v


class DeliberationStatusPayload(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    app_ids: list[str] = Field(alias="appIds")
    status: ApplicationStatus
    note: str | None = Field(default=None, max_length=5000)

    @field_validator("app_ids")
    @classmethod
    def _valid_uuid_list(cls, v: list[str]) -> list[str]:
        return [_valid_uuid(item) for item in v]


class DeliberationResetPayload(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    app_id: str = Field(alias="appId")
    stage: Stage

    @field_validator("app_id")
    @classmethod
    def _valid_uuid(cls, v: str) -> str:
        return _valid_uuid(v)


# --- Groups (admin/member write path, Slice 7) ---------------------


class GenerateGroupsPayload(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    cycle_id: str = Field(alias="cycleId", max_length=36)
    stage: AttendanceStage
    size: int = Field(default=5, ge=2, le=12)

    @field_validator("cycle_id")
    @classmethod
    def _valid_uuid(cls, v: str) -> str:
        return _valid_uuid(v)


class GenerateGroupsResult(BaseModel):
    groups_created: int
    applicants_assigned: int


class ClaimGroupPayload(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    group_id: str = Field(alias="groupId", max_length=36)

    @field_validator("group_id")
    @classmethod
    def _valid_uuid(cls, v: str) -> str:
        return _valid_uuid(v)


class ClaimGroupResult(BaseModel):
    group_id: str
    stage: Stage
    assignments_created: int


class ResetGroupsPayload(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    cycle_id: str = Field(alias="cycleId", max_length=36)
    stage: AttendanceStage

    @field_validator("cycle_id")
    @classmethod
    def _valid_uuid(cls, v: str) -> str:
        return _valid_uuid(v)


class ResetGroupsResult(BaseModel):
    groups_removed: int
