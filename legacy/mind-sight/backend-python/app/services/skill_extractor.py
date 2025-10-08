"""
Skill Extractor Service

Extracts technical and soft skills from conversation text using:
- Comprehensive regex pattern matching for 200+ skills
- spaCy NER for additional skill detection
- Frequency counting and confidence scoring

GPU-accelerated with spaCy CUDA support.
Ported from resume-builder with 2026 AI job market skills.
"""

import re
import json
import sys
from collections import Counter
from typing import Optional, List
from logging import getLogger

from app.models.database import Message, ExtractedSkill, SkillCategory
from app.services.device_manager import DeviceManager

logger = getLogger(__name__)


class SkillExtractor:
    """
    Extracts skills from conversation messages.

    Uses a combination of regex patterns and NLP techniques
    to identify, categorize, and score technical skills.
    Comprehensive coverage of 2026 AI job market skills.
    """

    # ==========================================================================
    # Comprehensive Skill Patterns - 2026 AI Job Market
    # ==========================================================================

    SKILL_PATTERNS: dict[str, List[str]] = {
        # Programming Languages
        "programming": [
            r"python",
            r"javascript",
            r"typescript",
            r"java(?!script)",
            r"c\+\+",
            r"c#",
            r"\bgo\b",
            r"golang",
            r"rust",
            r"php",
            r"ruby",
            r"swift",
            r"kotlin",
            r"scala",
            r"perl",
            r"\br\b",
            r"matlab",
            r"julia",
            r"haskell",
            r"elixir",
            r"clojure",
            r"lua",
            r"dart",
            r"zig",
            r"mojo",
            r"cuda",
            r"opencl",
            r"assembly",
            r"fortran",
            r"cobol",
            r"erlang",
            r"f#",
            r"ocaml",
            r"nim",
            r"crystal",
            r"v\s*lang",
            r"solidity",
            r"vyper",
            r"move",
        ],
        # AI/ML Core
        "ai-ml": [
            r"machine\s*learning",
            r"deep\s*learning",
            r"artificial\s*intelligence",
            r"\bai\b",
            r"\bml\b",
            r"neural\s*network",
            r"supervised\s*learning",
            r"unsupervised\s*learning",
            r"reinforcement\s*learning",
            r"transfer\s*learning",
            r"federated\s*learning",
            r"feature\s*engineering",
            r"model\s*training",
            r"hyperparameter\s*tuning",
            r"attention\s*mechanism",
            r"transformer",
            r"autoencoder",
            r"\bcnn\b",
            r"convolutional",
            r"\brnn\b",
            r"recurrent",
            r"\blstm\b",
            r"\bgru\b",
            r"graph\s*neural",
            r"\bgnn\b",
        ],
        # GenAI & LLMs (2024-2026 emerging)
        "genai-llm": [
            r"large\s*language\s*model",
            r"\bllm\b",
            r"generative\s*ai",
            r"gen\s*-?\s*ai",
            r"\bgpt\b",
            r"chatgpt",
            r"claude",
            r"gemini",
            r"llama",
            r"mistral",
            r"mixtral",
            r"falcon",
            r"bert",
            r"roberta",
            r"prompt\s*engineering",
            r"chain\s*-?\s*of\s*-?\s*thought",
            r"retrieval\s*augmented",
            r"\brag\b",
            r"fine\s*-?\s*tuning",
            r"\blora\b",
            r"\bqlora\b",
            r"peft",
            r"rlhf",
            r"langchain",
            r"llamaindex",
            r"vector\s*database",
        ],
        # NLP
        "nlp": [
            r"\bnlp\b",
            r"natural\s*language\s*processing",
            r"sentiment\s*analysis",
            r"named\s*entity\s*recognition",
            r"\bner\b",
            r"text\s*classification",
            r"question\s*answering",
            r"\bqa\b",
            r"machine\s*translation",
            r"summarization",
            r"text\s*generation",
            r"spacy",
            r"nltk",
            r"hugging\s*face",
            r"transformers",
            r"word2vec",
            r"glove",
            r"sentence\s*transformer",
        ],
        # Computer Vision
        "computer-vision": [
            r"computer\s*vision",
            r"\bcv\b",
            r"image\s*processing",
            r"object\s*detection",
            r"image\s*segmentation",
            r"pose\s*estimation",
            r"facial\s*recognition",
            r"ocr",
            r"optical\s*character",
            r"opencv",
            r"yolo",
            r"torchvision",
            r"stable\s*diffusion",
        ],
        # Data Science & Analytics
        "data-science": [
            r"data\s*science",
            r"data\s*analysis",
            r"data\s*visualization",
            r"data\s*engineering",
            r"data\s*pipeline",
            r"etl",
            r"data\s*warehouse",
            r"exploratory\s*data\s*analysis",
            r"\beda\b",
            r"statistical\s*analysis",
            r"regression",
            r"classification",
            r"clustering",
            r"pca",
            r"time\s*series",
            r"forecasting",
            r"anomaly\s*detection",
        ],
        # ML Frameworks & Tools
        "ml-frameworks": [
            r"tensorflow",
            r"pytorch",
            r"keras",
            r"jax",
            r"scikit\s*-?\s*learn",
            r"sklearn",
            r"xgboost",
            r"lightgbm",
            r"catboost",
            r"pandas",
            r"numpy",
            r"scipy",
            r"matplotlib",
            r"seaborn",
            r"plotly",
            r"streamlit",
            r"gradio",
            r"jupyter",
        ],
        # MLOps & Infrastructure
        "mlops": [
            r"mlops",
            r"model\s*deployment",
            r"model\s*serving",
            r"kubeflow",
            r"airflow",
            r"prefect",
            r"dagster",
            r"mlflow",
            r"wandb",
            r"tensorboard",
            r"triton",
        ],
        # Web & Mobile Development
        "web-mobile": [
            r"\breact\b",
            r"react\s*native",
            r"\bvue\b",
            r"angular",
            r"svelte",
            r"next\.?js",
            r"nuxt",
            r"remix",
            r"node\.?js",
            r"deno",
            r"bun",
            r"express",
            r"fastify",
            r"django",
            r"flask",
            r"fastapi",
            r"spring\s*boot",
            r"electron",
            r"pwa",
        ],
        # Cloud & DevOps
        "devops-cloud": [
            r"\baws\b",
            r"azure",
            r"\bgcp\b",
            r"docker",
            r"kubernetes",
            r"\bk8s\b",
            r"helm",
            r"terraform",
            r"ansible",
            r"ci\s*[/-]?\s*cd",
            r"\bgit\b",
            r"github",
            r"jenkins",
            r"argocd",
            r"devops",
            r"linux",
            r"\bbash\b",
            r"nginx",
            r"traefik",
        ],
        # Databases & Storage
        "database": [
            r"\bsql\b",
            r"mysql",
            r"postgresql",
            r"postgres",
            r"mongodb",
            r"redis",
            r"elasticsearch",
            r"faiss",
            r"pinecone",
            r"weaviate",
            r"prisma",
            r"drizzle",
            r"sequelize",
            r"sqlalchemy",
        ],
        # Security & Compliance
        "security": [
            r"cyber\s*security",
            r"application\s*security",
            r"penetration\s*testing",
            r"owasp",
            r"encryption",
            r"cryptography",
            r"oauth",
            r"jwt",
            r"zero\s*trust",
            r"ai\s*safety",
            r"model\s*security",
        ],
        # Big Data & Streaming
        "big-data": [
            r"big\s*data",
            r"\bspark\b",
            r"pyspark",
            r"hadoop",
            r"hive",
            r"kafka",
            r"pulsar",
            r"kinesis",
            r"flink",
            r"beam",
        ],
        # Soft Skills & Management
        "soft-skills": [
            r"leadership",
            r"team\s*lead",
            r"management",
            r"agile",
            r"scrum",
            r"communication",
            r"presentation",
            r"problem\s*solving",
            r"critical\s*thinking",
            r"teamwork",
            r"mentoring",
        ],
        # Emerging & Specialized
        "emerging": [
            r"quantum\s*computing",
            r"edge\s*computing",
            r"iot",
            r"blockchain",
            r"web3",
            r"smart\s*contract",
            r"solidity",
            r"ar",
            r"vr",
            r"augmented\s*reality",
            r"virtual\s*reality",
        ],
    }

    # Compiled patterns for performance
    _compiled_patterns: dict[str, re.Pattern] = {}

    def __init__(
        self,
        spacy_model: Optional[str] = None,
        device: Optional[str] = None,
    ):
        """
        Initialize the skill extractor.

        Args:
            spacy_model: Optional spaCy model name for NER enhancement.
            device: Device to use for spaCy GPU acceleration.
        """
        self._nlp = None
        self._spacy_model = spacy_model or "en_core_web_sm"
        self._device = device or DeviceManager.get_device()
        self._compile_patterns()
        logger.info(f"SkillExtractor initialized (device: {self._device})")

    def _count_skills(self) -> int:
        """Count total number of skill patterns."""
        return sum(len(patterns) for patterns in self.SKILL_PATTERNS.values())

    def _compile_patterns(self) -> None:
        """Compile regex patterns for efficient matching."""
        for category, patterns in self.SKILL_PATTERNS.items():
            combined = "|".join(f"({p})" for p in patterns)
            self._compiled_patterns[category] = re.compile(
                rf"\b({combined})\b",
                re.IGNORECASE,
            )

    def _load_spacy(self) -> None:
        """Lazy load spaCy model with GPU support if available."""
        if self._nlp is not None:
            return

        try:
            import spacy

            # Try to enable GPU for spaCy (requires cupy)
            if self._device == "cuda":
                try:
                    spacy.prefer_gpu()
                    logger.info("spaCy GPU acceleration enabled")
                except Exception as e:
                    logger.info(f"spaCy GPU not available, using CPU: {e}")

            self._nlp = spacy.load(self._spacy_model)
            logger.info(f"Loaded spaCy model: {self._spacy_model}")
        except OSError:
            logger.warning(
                f"spaCy model {self._spacy_model} not found, using regex only"
            )
            self._nlp = None
        except Exception as e:
            logger.error(f"Failed to load spaCy: {e}")
            self._nlp = None

    def _normalize_skill_name(self, skill: str) -> str:
        """Normalize skill name for consistent counting."""
        normalized = skill.lower().strip()

        # Normalize common variations
        normalizations = {
            "nodejs": "node.js",
            "nextjs": "next.js",
            "react.js": "react",
            "reactjs": "react",
            "vue.js": "vue",
            "vuejs": "vue",
            "scikit-learn": "scikit-learn",
            "sklearn": "scikit-learn",
            "k8s": "kubernetes",
            "postgres": "postgresql",
            "mongo": "mongodb",
            "fullstack": "full-stack",
            "machine learning": "machine-learning",
            "deep learning": "deep-learning",
            "data science": "data-science",
            "natural language processing": "nlp",
            "computer vision": "computer-vision",
            "ci/cd": "ci-cd",
            "gen ai": "genai",
            "gen-ai": "genai",
            "large language model": "llm",
        }

        # Apply normalizations
        for variation, canonical in normalizations.items():
            if variation in normalized:
                normalized = canonical
                break

        return normalized.replace(" ", "-")

    def _categorize_skill(self, skill: str) -> SkillCategory:
        """Determine the category of a skill."""
        skill_lower = skill.lower()

        # Map internal categories to SkillCategory enum
        category_map = {
            "programming": SkillCategory.PROGRAMMING,
            "ai-ml": SkillCategory.DATA_SCIENCE,
            "genai-llm": SkillCategory.DATA_SCIENCE,
            "nlp": SkillCategory.DATA_SCIENCE,
            "computer-vision": SkillCategory.DATA_SCIENCE,
            "data-science": SkillCategory.DATA_SCIENCE,
            "ml-frameworks": SkillCategory.DATA_SCIENCE,
            "mlops": SkillCategory.DEVOPS_CLOUD,
            "web-mobile": SkillCategory.WEB_MOBILE,
            "devops-cloud": SkillCategory.DEVOPS_CLOUD,
            "database": SkillCategory.DATABASE,
            "security": SkillCategory.OTHER,
            "big-data": SkillCategory.DATA_SCIENCE,
            "blockchain": SkillCategory.OTHER,
            "soft-skills": SkillCategory.SOFT_SKILLS,
            "emerging": SkillCategory.OTHER,
        }

        for category, pattern in self._compiled_patterns.items():
            if pattern.search(skill_lower):
                return category_map.get(category, SkillCategory.OTHER)

        return SkillCategory.OTHER

    def extract(
        self,
        messages: List[Message],
        min_confidence: float = 0.3,
        min_frequency: int = 1,
        max_skills: int = 100,
    ) -> List[ExtractedSkill]:
        """
        Extract skills from a list of messages using batch NLP processing.

        Args:
            messages: List of conversation messages to analyze.
            min_confidence: Minimum confidence threshold (0-1). Default 0.3.
            min_frequency: Minimum number of mentions required. Default 1.
            max_skills: Maximum number of skills to return. Default 100.

        Returns:
            List of extracted skills sorted by frequency and confidence.
        """
        logger.info(f"Extracting skills from {len(messages)} messages")

        # Filter out system messages
        user_messages = [m for m in messages if m.role != "system"]
        logger.info(f"Processing {len(user_messages)} non-system messages")

        # Track skill occurrences and sources
        skill_counts: Counter = Counter()
        skill_sources: dict[str, set[str]] = {}

        # Process messages - use spaCy if available for NER enhancement
        self._load_spacy()

        if self._nlp is not None and len(user_messages) > 0:
            # Use nlp.pipe() for efficient batch processing
            logger.info("Running spaCy NER batch processing...")
            texts = [m.content for m in user_messages]

            # Batch size for GPU efficiency
            batch_size = min(500, len(texts))
            processed = 0
            total = len(user_messages)

            for doc in self._nlp.pipe(texts, batch_size=batch_size):
                message = user_messages[processed]
                found_skills = self._extract_from_text_with_ner(message.content, doc)

                for skill in found_skills:
                    normalized = self._normalize_skill_name(skill)
                    skill_counts[normalized] += 1

                    if normalized not in skill_sources:
                        skill_sources[normalized] = set()
                    skill_sources[normalized].add(message.id)

                processed += 1

                # Log and print progress every 500 messages
                if processed % 500 == 0:
                    pct = (processed / total) * 30  # Skills is 0-30% of total
                    logger.info(f"Skills: {processed}/{total} messages ({pct:.0f}%)")
                    progress_json = json.dumps(
                        {
                            "stage": "skills",
                            "current": processed,
                            "total": total,
                            "message": f"Extracting skills: {processed}/{total}",
                            "percentage": pct,
                        }
                    )
                    print(f"PROGRESS:{progress_json}", flush=True)
                    sys.stdout.flush()

            logger.info(f"Completed processing {processed} messages")
        else:
            # Fallback to regex-only
            logger.info("Using regex-only extraction (spaCy not available)")
            for idx, message in enumerate(user_messages):
                found_skills = self._extract_from_text(message.content)

                for skill in found_skills:
                    normalized = self._normalize_skill_name(skill)
                    skill_counts[normalized] += 1

                    if normalized not in skill_sources:
                        skill_sources[normalized] = set()
                    skill_sources[normalized].add(message.id)

                if (idx + 1) % 2000 == 0:
                    logger.info(f"Processed {idx + 1}/{len(user_messages)} messages")

        # Calculate confidence based on frequency distribution
        max_freq = max(skill_counts.values()) if skill_counts else 1

        # Build skill objects
        import uuid

        extracted_skills: List[ExtractedSkill] = []

        for skill_name, frequency in skill_counts.most_common():
            if frequency < min_frequency:
                continue

            # Confidence is based on relative frequency
            confidence = min(1.0, (frequency / max_freq) * 0.7 + 0.3)

            if confidence < min_confidence:
                continue

            category = self._categorize_skill(skill_name)

            extracted_skills.append(
                ExtractedSkill(
                    id=str(uuid.uuid4()),
                    name=skill_name,
                    category=category,
                    frequency=frequency,
                    confidence=round(confidence, 3),
                    sources=list(skill_sources.get(skill_name, []))[:10],
                )
            )

            if len(extracted_skills) >= max_skills:
                break

        logger.info(
            f"Extracted {len(extracted_skills)} skills from {len(skill_counts)} unique matches"
        )
        return extracted_skills

    def _extract_from_text(self, text: str) -> List[str]:
        """Extract skill mentions from a single text string using regex."""
        found_skills: List[str] = []

        for category, pattern in self._compiled_patterns.items():
            matches = pattern.findall(text)
            for match in matches:
                if isinstance(match, tuple):
                    skill = next((m for m in match if m), None)
                else:
                    skill = match

                if skill:
                    found_skills.append(skill)

        return found_skills

    def _extract_from_text_with_ner(self, text: str, doc) -> List[str]:
        """Extract skills from text using regex + spaCy NER."""
        found_skills = self._extract_from_text(text)

        # Enhance with spaCy NER entities
        for ent in doc.ents:
            if ent.label_ in ("ORG", "PRODUCT", "WORK_OF_ART", "GPE"):
                if self._is_likely_tech(ent.text):
                    found_skills.append(ent.text)

        return found_skills

    def _is_likely_tech(self, text: str) -> bool:
        """Heuristic to check if a named entity is likely a technology."""
        text_lower = text.lower()

        # Check against known patterns
        for pattern in self._compiled_patterns.values():
            if pattern.search(text_lower):
                return True

        # Additional tech indicators
        tech_indicators = [
            "framework",
            "library",
            "sdk",
            "api",
            "platform",
            "tool",
            "engine",
            "runtime",
            "database",
            "cloud",
            "ai",
            "ml",
        ]

        return any(indicator in text_lower for indicator in tech_indicators)


__all__ = ["SkillExtractor"]
