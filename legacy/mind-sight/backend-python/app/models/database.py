"""
Database Models

Pydantic models for the MindSight database schema.
Defines all data structures used throughout the application.
"""

from enum import Enum
from typing import Optional, List
from pydantic import BaseModel, Field

# =============================================================================
# Enums
# =============================================================================


class SentimentLabel(str, Enum):
    """Sentiment classification labels."""

    POSITIVE = "POSITIVE"
    NEGATIVE = "NEGATIVE"
    NEUTRAL = "NEUTRAL"


class SkillCategory(str, Enum):
    """Skill categories for classification."""

    PROGRAMMING = "programming"
    DATA_SCIENCE = "data_science"
    WEB_MOBILE = "web_mobile"
    DEVOPS_CLOUD = "devops_cloud"
    DATABASE = "database"
    SOFT_SKILLS = "soft_skills"
    OTHER = "other"


class TimelineEventType(str, Enum):
    """Types of timeline events."""

    ACHIEVEMENT = "achievement"
    DEPLOYMENT = "deployment"
    LEARNING = "learning"
    MILESTONE = "milestone"


# =============================================================================
# Core Models
# =============================================================================


class Message(BaseModel):
    """A single message in a conversation."""

    id: str = Field(..., description="Unique message identifier")
    role: str = Field(..., description="Message role: user, assistant, or system")
    content: str = Field(..., description="Message content text")
    timestamp: Optional[int] = Field(None, description="Unix timestamp in milliseconds")
    metadata: dict = Field(default_factory=dict, description="Additional metadata")


class Conversation(BaseModel):
    """A conversation containing multiple messages."""

    id: str = Field(..., description="Unique conversation identifier")
    title: str = Field(..., description="Conversation title")
    platform: str = Field(default="generic", description="Source platform")
    messages: List[Message] = Field(
        default_factory=list, description="Messages in conversation"
    )
    timestamp: Optional[int] = Field(None, description="Creation timestamp")


# =============================================================================
# Analysis Results
# =============================================================================


class SentimentData(BaseModel):
    """Sentiment analysis result for a message."""

    timestamp: Optional[int] = Field(None, description="Message timestamp")
    message_type: str = Field(..., description="Message type: user or assistant")
    label: SentimentLabel = Field(..., description="Sentiment classification")
    score: float = Field(..., ge=0, le=1, description="Confidence score")


class ExtractedSkill(BaseModel):
    """A skill extracted from conversation text."""

    id: str = Field(..., description="Unique skill identifier")
    name: str = Field(..., description="Skill name")
    category: SkillCategory = Field(..., description="Skill category")
    frequency: int = Field(..., ge=1, description="Number of mentions")
    confidence: float = Field(..., ge=0, le=1, description="Extraction confidence")
    sources: List[str] = Field(default_factory=list, description="Source message IDs")


class ExtractedAchievement(BaseModel):
    """An achievement detected from conversation text."""

    id: str = Field(..., description="Unique achievement identifier")
    description: str = Field(..., description="Achievement description")
    context: str = Field(default="", description="Surrounding context")
    sentiment_score: float = Field(
        ..., ge=-1, le=1, description="Sentiment impact score"
    )
    date: Optional[int] = Field(None, description="Achievement date/timestamp")
    skills: List[str] = Field(default_factory=list, description="Associated skills")


class TopicCluster(BaseModel):
    """A topic cluster from topic modeling."""

    id: str = Field(..., description="Unique cluster identifier")
    topic_id: int = Field(..., description="Topic ID")
    keywords: List[str] = Field(..., description="Top keywords for topic")
    weight: float = Field(..., ge=0, le=1, description="Topic weight/importance")


class TimelineEvent(BaseModel):
    """An event on the professional timeline."""

    id: str = Field(..., description="Unique event identifier")
    date: Optional[int] = Field(None, description="Event date/timestamp")
    event: str = Field(..., description="Event description")
    type: TimelineEventType = Field(..., description="Event type")


class JobDescription(BaseModel):
    """A job description for matching."""

    id: str = Field(..., description="Unique job identifier")
    title: str = Field(..., description="Job title")
    company: Optional[str] = Field(None, description="Company name")
    description: str = Field(..., description="Job description text")
    requirements: List[str] = Field(default_factory=list, description="Required skills")


class JobMatch(BaseModel):
    """A job match result."""

    job_id: str = Field(..., description="Matched job ID")
    score: float = Field(..., ge=0, le=1, description="Match score")
    matched_skills: List[str] = Field(..., description="Matched skill names")
    missing_skills: List[str] = Field(
        default_factory=list, description="Missing required skills"
    )


class AnalysisResult(BaseModel):
    """Complete analysis result from the pipeline."""

    skills: List[ExtractedSkill] = Field(default_factory=list)
    achievements: List[ExtractedAchievement] = Field(default_factory=list)
    timeline: List[TimelineEvent] = Field(default_factory=list)
    topics: List[TopicCluster] = Field(default_factory=list)
    sentiments: List[SentimentData] = Field(default_factory=list)


__all__ = [
    "SentimentLabel",
    "SkillCategory",
    "TimelineEventType",
    "Message",
    "Conversation",
    "SentimentData",
    "ExtractedSkill",
    "ExtractedAchievement",
    "TopicCluster",
    "TimelineEvent",
    "JobDescription",
    "JobMatch",
    "AnalysisResult",
]
