"""
MindSight Python Microservice

FastAPI application providing CUDA-accelerated NLP services for
conversation analysis, including:
- GPU-accelerated sentiment analysis (DistilBERT)
- GPU-accelerated skill extraction (spaCy)
- FAISS semantic search with GPU support
- SWARM multi-agent analysis
- Achievement detection with sentiment scoring
"""

import json
import os
import sys
import asyncio
import logging
from contextlib import asynccontextmanager
from typing import Optional, Any

from fastapi import FastAPI, HTTPException, UploadFile, File
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field
from uvicorn import Config, Server

# Configure logging
logging.basicConfig(
    level=logging.INFO, format="%(asctime)s - %(name)s - %(levelname)s - %(message)s"
)
logger = logging.getLogger(__name__)

# Configuration
PORT = int(os.getenv("PYTHON_SERVICE_PORT", os.getenv("MINDSIGHT_PORT", 61188)))
HOST = os.getenv("MINDSIGHT_HOST", "127.0.0.1")


# Pydantic models
class QueryRequest(BaseModel):
    query: str = Field(..., min_length=1, max_length=1000)
    top_k: int = Field(default=5, ge=1, le=20)


class InsightRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=50000)
    num_agents: int = Field(default=3, ge=1, le=6)


class AnalyzeRequest(BaseModel):
    conversation_id: str
    options: dict = Field(default_factory=dict)


class HealthResponse(BaseModel):
    status: str
    device: Optional[str] = None
    components: dict = Field(default_factory=dict)


# Global service references
device_manager = None
sentiment_analyzer = None
skill_extractor = None
achievement_detector = None
faiss_service = None
swarm_service = None


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Lifespan context manager for startup and shutdown."""
    global device_manager, sentiment_analyzer, skill_extractor
    global achievement_detector, faiss_service, swarm_service

    logger.info("Starting MindSight Python Microservice...")

    from app.services.device_manager import DeviceManager

    device_manager = DeviceManager()
    device_type = device_manager.get_device()
    logger.info(f"Device detected: {device_type}")

    from app.services.sentiment_analyzer import SentimentAnalyzer

    sentiment_analyzer = SentimentAnalyzer(
        model_name="distilbert-base-uncased-finetuned-sst-2-english", device=device_type
    )
    logger.info("Sentiment analyzer initialized")

    from app.services.skill_extractor import SkillExtractor

    skill_extractor = SkillExtractor(spacy_model="en_core_web_sm", device=device_type)
    logger.info("Skill extractor initialized")

    from app.services.achievement_detector import AchievementDetector

    achievement_detector = AchievementDetector(
        sentiment_analyzer=sentiment_analyzer.analyze_score
    )
    logger.info("Achievement detector initialized")

    from app.services.faiss_service import FaissService

    faiss_service = FaissService(
        model_name="all-MiniLM-L6-v2",
        device=device_type,
        index_path="db/faiss_index.index",
    )
    logger.info("FAISS service initialized")

    from app.services.swarm_service import SwarmService

    swarm_service = SwarmService()
    logger.info("SWARM service initialized")

    logger.info("MindSight Python Microservice ready!")

    yield

    logger.info("Shutting down MindSight Python Microservice...")
    if faiss_service:
        faiss_service.save_index()
    logger.info("Shutdown complete")


app = FastAPI(
    title="MindSight NLP Microservice",
    description="CUDA-accelerated NLP services for conversation analysis",
    version="1.0.0",
    lifespan=lifespan,
)

# CORS middleware — restrict to known local origins only; no wildcard with credentials
_ALLOWED_ORIGINS = [
    "http://localhost:55579",
    "http://127.0.0.1:55579",
    "capacitor://localhost",
]
app.add_middleware(
    CORSMiddleware,
    allow_origins=_ALLOWED_ORIGINS,
    allow_credentials=True,
    allow_methods=["GET", "POST"],
    allow_headers=["Content-Type"],
)


@app.get("/", response_model=dict)
async def root():
    return {
        "service": "MindSight NLP Microservice",
        "version": "1.0.0",
        "status": "operational",
        "device": device_manager.get_device() if device_manager else None,
    }


@app.get("/health", response_model=HealthResponse)
async def health_check():
    components = {
        "device_manager": device_manager is not None,
        "sentiment_analyzer": sentiment_analyzer is not None,
        "skill_extractor": skill_extractor is not None,
        "achievement_detector": achievement_detector is not None,
        "faiss_service": faiss_service is not None,
        "swarm_service": swarm_service is not None,
    }
    return HealthResponse(
        status="healthy" if all(components.values()) else "degraded",
        device=device_manager.get_device() if device_manager else None,
        components=components,
    )


@app.post("/ingest")
async def ingest_conversations(file: UploadFile = File(...)):
    try:
        content = await file.read()
        data = json.loads(content.decode("utf-8"))
        messages = _extract_messages(data)
        if not messages:
            raise HTTPException(status_code=400, detail="No messages found in file")
        results = await _run_analysis_pipeline(messages)
        return {
            "status": "success",
            "message": f"Processed {len(messages)} messages",
            "results": results,
        }
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Ingestion failed: {e}")
        raise HTTPException(status_code=500, detail=str(e))


@app.post("/query")
async def query_conversations(request: QueryRequest):
    try:
        if not faiss_service:
            raise HTTPException(status_code=503, detail="FAISS service not ready")
        results = await faiss_service.search(query=request.query, top_k=request.top_k)
        return {"status": "success", "query": request.query, "results": results}
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Query failed: {e}")
        raise HTTPException(status_code=500, detail=str(e))


@app.post("/insights")
async def generate_insights(request: InsightRequest):
    try:
        if not swarm_service:
            raise HTTPException(status_code=503, detail="SWARM service not ready")
        result = await swarm_service.run_parallel_analysis(
            prompt=request.text, num_agents=request.num_agents
        )
        return {
            "status": "success",
            "insights": result.get("synthesis", ""),
            "individual_insights": result.get("individual_insights", []),
            "execution_time": result.get("execution_time", 0),
        }
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Insight generation failed: {e}")
        raise HTTPException(status_code=500, detail=str(e))


@app.post("/analyze")
async def analyze_conversation(request: AnalyzeRequest):
    """Run complete analysis on a conversation by ID."""
    try:
        if not faiss_service:
            raise HTTPException(status_code=503, detail="FAISS service not ready")
        if not sentiment_analyzer:
            raise HTTPException(status_code=503, detail="Sentiment analyzer not ready")
        results = await faiss_service.search_by_conversation(request.conversation_id)  # type: ignore[attr-defined,misc]
        if not results:
            raise HTTPException(status_code=404, detail="Conversation not found")
        messages = [{"id": r.get("id"), "content": r.get("text")} for r in results]
        sentiments = await asyncio.to_thread(
            sentiment_analyzer.analyze_messages, messages, 100
        )  # type: ignore[arg-type]
        return {
            "status": "success",
            "conversation_id": request.conversation_id,
            "message_count": len(messages),
            "sentiments": sentiments,
            "options": request.options,
        }
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Analysis failed: {e}")
        raise HTTPException(status_code=500, detail=str(e))


def _extract_messages(data: Any) -> list:
    messages = []
    if isinstance(data, list):
        for item in data:
            if isinstance(item, dict):
                if item.get("messages"):
                    messages.extend(item["messages"])
                elif item.get("content"):
                    messages.append(item)
    elif isinstance(data, dict):
        if data.get("conversation"):
            messages = data["conversation"]
        elif data.get("messages"):
            messages = data["messages"]
        elif data.get("content"):
            messages = [data]
    normalized = []
    for msg in messages:
        if isinstance(msg, dict):
            normalized.append(
                {
                    "id": msg.get("id") or msg.get("uuid", ""),
                    "role": msg.get("role", "user"),
                    "content": str(msg.get("content", "") or msg.get("text", "")),
                    "timestamp": msg.get("timestamp") or msg.get("created_at") or 0,
                }
            )
    return normalized


async def _run_analysis_pipeline(messages: list) -> dict:
    results: dict[str, Any] = {}
    if sentiment_analyzer:
        from app.models.database import Message

        message_objs = [Message(**msg) for msg in messages]
        print(
            "PROGRESS:"
            + json.dumps(
                {
                    "stage": "sentiment",
                    "current": 0,
                    "total": len(message_objs),
                    "message": "Analyzing sentiment...",
                    "percentage": 30,
                }
            ),
            flush=True,
        )
        sentiments = await asyncio.to_thread(
            sentiment_analyzer.analyze_messages, message_objs, 100
        )
        results["sentiments"] = len(sentiments)
    if skill_extractor:
        from app.models.database import Message

        print(
            "PROGRESS:"
            + json.dumps(
                {
                    "stage": "skills",
                    "current": 0,
                    "total": len(messages),
                    "message": "Extracting skills...",
                    "percentage": 0,
                }
            ),
            flush=True,
        )
        skills = await asyncio.to_thread(
            skill_extractor.extract, [Message(**msg) for msg in messages]
        )
        results["skills"] = len(skills)
        results["skill_names"] = [s.name for s in skills[:10]]
    if achievement_detector:
        from app.models.database import Message

        print(
            "PROGRESS:"
            + json.dumps(
                {
                    "stage": "achievements",
                    "current": 0,
                    "total": len(messages),
                    "message": "Detecting achievements...",
                    "percentage": 60,
                }
            ),
            flush=True,
        )
        achievements = await asyncio.to_thread(
            achievement_detector.detect, [Message(**msg) for msg in messages]
        )
        results["achievements"] = len(achievements)
    if faiss_service:
        print(
            "PROGRESS:"
            + json.dumps(
                {
                    "stage": "embedding",
                    "current": 0,
                    "total": len(messages),
                    "message": "Generating embeddings...",
                    "percentage": 80,
                }
            ),
            flush=True,
        )
        await faiss_service.add_messages(messages)
        print(
            "PROGRESS:"
            + json.dumps(
                {
                    "stage": "complete",
                    "current": len(messages),
                    "total": len(messages),
                    "message": "Analysis complete",
                    "percentage": 100,
                }
            ),
            flush=True,
        )
    results["total_messages"] = len(messages)
    return results


async def main():
    config = Config(app=app, host=HOST, port=PORT, log_level="info")
    server = Server(config)
    await server.serve()


if __name__ == "__main__":
    if "--no-cuda" in sys.argv:
        os.environ["MINDSIGHT_DISABLE_CUDA"] = "1"
    if os.getenv("MINDSIGHT_PORT"):
        PORT = int(os.getenv("MINDSIGHT_PORT") or PORT)
    print(f"Starting MindSight NLP Microservice on http://{HOST}:{PORT}")
    asyncio.run(main())
