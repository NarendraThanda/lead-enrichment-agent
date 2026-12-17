"""Contracts for model generation and for the durable batch output."""

import re
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, str_strip_whitespace=True)


class Member(Strict):
    name: str = Field(min_length=3, max_length=85)
    role: str = Field(min_length=2, max_length=95)
    linkedin_url: str | None


class Extraction(Strict):
    product_sentence: str = Field(min_length=12, max_length=240)
    capability_sentence: str = Field(min_length=12, max_length=240)
    target_audience: str = Field(min_length=4, max_length=180)
    contact_points: list[str] = Field(max_length=25)
    leadership: list[Member] = Field(max_length=10)
    confidence: float = Field(ge=0, le=1)

    @model_validator(mode="after")
    def audience_is_a_segment(self):
        if "@" in self.target_audience or any(
            person.name.casefold() in self.target_audience.casefold()
            for person in self.leadership
        ):
            raise ValueError(
                "Describe a customer segment, excluding contacts and leadership"
            )
        return self

    @field_validator("product_sentence", "capability_sentence")
    @classmethod
    def one_sentence(cls, value: str) -> str:
        if re.search(r"[.!?]\s", value) or value[-1] not in ".!?":
            raise ValueError("Write one sentence ending in a period")
        return value


class VerifiedMember(Member):
    source_url: str


class Usage(Strict):
    model: str
    input_tokens: int = 0
    output_tokens: int = 0
    estimated_api_cost_usd: float = 0.0


class Result(Strict):
    domain: str
    status: Literal["ok", "partial", "failed"] = "failed"
    company_overview: str | None = None
    target_audience: str | None = None
    contact_points: list[str] = Field(default_factory=list)
    leadership: list[VerifiedMember] = Field(default_factory=list)
    confidence: float = Field(default=0, ge=0, le=1)
    sources: list[str] = Field(default_factory=list)
    contact_sources: dict[str, str] = Field(default_factory=dict)
    usage: Usage
    warnings: list[str] = Field(default_factory=list)
