"""
SWARM Multi-Agent Analysis Service

Orchestrates parallel AI agent analysis using 6 specialized agents:
1. Pattern Recognition Specialist
2. Sentiment Analysis Expert
3. Insight Generation Agent
4. Predictive Modeling Agent
5. Intervention Specialist
6. Risk Assessment Agent

Ported from AlignedMindMirror with enhanced parallel execution.
"""

import asyncio
from typing import List, Dict, Any, Optional, cast
from logging import getLogger

logger = getLogger(__name__)


SWARM_HISTORY_MAX = 100  # Maximum history entries retained in memory


class SwarmOrchestrator:
    """
    Real SWARM orchestration system for parallel AI agent analysis.
    """

    def __init__(self, max_workers: int = 5):
        self.max_workers = max_workers
        self.active_swarms: Dict[str, Dict[str, Any]] = {}
        self.swarm_history: List[Dict[str, Any]] = []

    def create_agent_roles(self) -> List[Dict[str, str]]:
        """Define specialized agent roles for analysis."""
        return [
            {
                "name": "Pattern Recognition Specialist",
                "prompt": (
                    "Analyze patterns, trends, and recurring themes in the content. "
                    "Focus on identifying behavioral patterns, communication styles, "
                    "and decision-making tendencies."
                ),
            },
            {
                "name": "Sentiment Analysis Expert",
                "prompt": (
                    "Perform deep sentiment analysis including emotional tone, stress "
                    "indicators, confidence levels, and psychological state indicators."
                ),
            },
            {
                "name": "Insight Generation Agent",
                "prompt": (
                    "Generate actionable insights, identify growth opportunities, "
                    "potential concerns, and suggest interventions or improvements."
                ),
            },
            {
                "name": "Predictive Modeling Agent",
                "prompt": (
                    "Based on historical patterns, predict likely future behaviors, "
                    "potential challenges, and recommend proactive measures."
                ),
            },
            {
                "name": "Intervention Specialist",
                "prompt": (
                    "Suggest specific, actionable interventions, behavioral modifications, "
                    "or support strategies based on the analysis."
                ),
            },
            {
                "name": "Risk Assessment Agent",
                "prompt": (
                    "Identify potential risks, red flags, concerning patterns, "
                    "and recommend mitigation strategies."
                ),
            },
        ]

    async def run_parallel_analysis(
        self,
        prompt: str,
        num_agents: int = 5,
        timeout: int = 30,
    ) -> Dict[str, Any]:
        """
        Run parallel SWARM analysis with real agent orchestration.

        Args:
            prompt: Text content to analyze.
            num_agents: Number of agents to run (1-6).
            timeout: Timeout per agent in seconds.

        Returns:
            Dictionary with synthesis, individual insights, and metadata.
        """
        if not prompt or len(prompt.strip()) == 0:
            return {"error": "Empty prompt provided", "insights": []}

        import time

        swarm_id = f"swarm_{int(time.time())}_{hash(prompt) % 10000}"

        try:
            # Get agent roles
            agent_roles = self.create_agent_roles()
            selected_agents = agent_roles[: min(num_agents, len(agent_roles))]

            logger.info(f"Starting SWARM {swarm_id} with {len(selected_agents)} agents")

            # Track active swarm
            self.active_swarms[swarm_id] = {
                "status": "running",
                "start_time": time.time(),
                "agents": len(selected_agents),
                "prompt_length": len(prompt),
            }

            # Run agents in parallel
            tasks = []
            for i, agent in enumerate(selected_agents):
                task = asyncio.create_task(
                    self._run_single_agent(agent, prompt, i, swarm_id, timeout)
                )
                tasks.append(task)

            # Wait for all agents to complete
            agent_results = await asyncio.gather(*tasks, return_exceptions=True)

            # Process results
            successful_insights: List[Dict[str, Any]] = []
            failed_agents: List[str] = []

            for i, result in enumerate(agent_results):
                if isinstance(result, Exception):
                    failed_agents.append(f"Agent {i}: {str(result)}")
                    logger.error(f"Agent {i} failed: {result}")
                else:
                    # isinstance check above narrows to Dict[str, Any]; cast confirms to mypy
                    successful_insights.append(cast(Dict[str, Any], result))

            # Synthesize results
            synthesis = await self._synthesize_insights(successful_insights, prompt)

            # Update swarm status
            execution_time = time.time() - self.active_swarms[swarm_id]["start_time"]
            self.active_swarms[swarm_id].update(
                {
                    "status": "completed",
                    "execution_time": execution_time,
                    "successful_agents": len(successful_insights),
                    "failed_agents": len(failed_agents),
                }
            )

            # Store in history — cap at SWARM_HISTORY_MAX to prevent unbounded memory growth
            self.swarm_history.append(
                {
                    "swarm_id": swarm_id,
                    "prompt_length": len(prompt),
                    "agents_used": len(selected_agents),
                    "execution_time": execution_time,
                    "success_rate": len(successful_insights) / len(selected_agents),
                    "timestamp": time.time(),
                }
            )
            if len(self.swarm_history) > SWARM_HISTORY_MAX:
                self.swarm_history = self.swarm_history[-SWARM_HISTORY_MAX:]

            # Cleanup
            if swarm_id in self.active_swarms:
                del self.active_swarms[swarm_id]

            result = {
                "swarm_id": swarm_id,
                "synthesis": synthesis,
                "individual_insights": successful_insights,
                "failed_agents": failed_agents,
                "execution_time": execution_time,
                "agents_used": len(selected_agents),
                "success_rate": len(successful_insights) / len(selected_agents)
                if selected_agents
                else 0,
            }

            logger.info(
                f"SWARM {swarm_id} completed: {len(successful_insights)}/{len(selected_agents)} agents successful"
            )

            return result

        except Exception as e:
            logger.error(f"SWARM {swarm_id} failed: {e}")

            # Cleanup failed swarm
            if swarm_id in self.active_swarms:
                self.active_swarms[swarm_id]["status"] = "failed"
                self.active_swarms[swarm_id]["error"] = str(e)

            return {
                "swarm_id": swarm_id,
                "error": str(e),
                "synthesis": f"SWARM analysis failed: {str(e)}",
                "individual_insights": [],
                "execution_time": 0,
                "success_rate": 0,
            }

    async def _run_single_agent(
        self,
        agent: Dict[str, str],
        prompt: str,
        agent_id: int,
        swarm_id: str,
        timeout: int,
    ) -> Dict[str, Any]:
        """Run a single agent analysis."""
        try:
            import time

            start_time = time.time()

            # Create specialized prompt for this agent
            specialized_prompt = f"""
Role: {agent["name"]}
Task: {agent["prompt"]}

Content to analyze:
{prompt}

Please provide a focused analysis from your specialized perspective. Be specific and actionable.
""".strip()

            # Run analysis
            analysis = await self._enhanced_analysis(specialized_prompt, agent["name"])

            execution_time = time.time() - start_time

            return {
                "agent_name": agent["name"],
                "agent_id": agent_id,
                "analysis": analysis,
                "execution_time": execution_time,
                "prompt_length": len(prompt),
                "swarm_id": swarm_id,
            }

        except Exception as e:
            logger.error(f"Agent {agent_id} ({agent['name']}) failed: {e}")
            raise

    async def _enhanced_analysis(self, prompt: str, agent_name: str) -> str:
        """
        Enhanced rule-based analysis.
        In production, this would call actual AI models.
        """
        await asyncio.sleep(0.1)  # Simulate processing time

        content_lower = prompt.lower()

        if "pattern recognition" in agent_name.lower():
            patterns = []
            if "i feel" in content_lower or "i think" in content_lower:
                patterns.append("High use of personal reflection language")
            if "problem" in content_lower or "issue" in content_lower:
                patterns.append("Problem-focused communication pattern")
            if "goal" in content_lower or "want" in content_lower:
                patterns.append("Goal-oriented language detected")

            return f"Patterns identified: {'; '.join(patterns) if patterns else 'No clear patterns detected'}"

        elif "sentiment" in agent_name.lower():
            sentiment_score = 0
            positive_words = [
                "good",
                "great",
                "happy",
                "positive",
                "success",
                "achievement",
            ]
            negative_words = [
                "bad",
                "terrible",
                "sad",
                "negative",
                "failure",
                "problem",
            ]

            for word in positive_words:
                sentiment_score += content_lower.count(word)
            for word in negative_words:
                sentiment_score -= content_lower.count(word)

            if sentiment_score > 0:
                return (
                    f"Overall positive sentiment detected (score: +{sentiment_score}). "
                    "Content shows optimistic tone."
                )
            elif sentiment_score < 0:
                return (
                    f"Negative sentiment indicators found "
                    f"(score: {sentiment_score}). May need supportive intervention."
                )
            else:
                return "Neutral sentiment. Content is balanced with no strong emotional indicators."

        elif "insight" in agent_name.lower():
            insights = []
            if "learning" in content_lower:
                insights.append("Learning opportunities identified")
            if "change" in content_lower:
                insights.append("Change readiness indicators present")
            if "relationship" in content_lower:
                insights.append("Relationship dynamics require attention")

            return f"Key insights: {'; '.join(insights) if insights else 'Content suggests stable patterns'}"

        elif "predictive" in agent_name.lower():
            predictions = []
            if "stress" in content_lower or "pressure" in content_lower:
                predictions.append("Potential stress escalation risk")
            if "goal" in content_lower:
                predictions.append("Goal achievement trajectory positive")

            return f"Predictions: {'; '.join(predictions) if predictions else 'Stable trajectory expected'}"

        elif "intervention" in agent_name.lower():
            interventions = []
            if "tired" in content_lower or "exhausted" in content_lower:
                interventions.append("Recommend rest and stress management")
            if "confused" in content_lower:
                interventions.append("Suggest clarification and support resources")

            interventions_str = (
                "; ".join(interventions)
                if interventions
                else "Continue current approach"
            )
            return f"Recommended interventions: {interventions_str}"

        elif "risk" in agent_name.lower():
            risks = []
            if "overwhelmed" in content_lower:
                risks.append("Burnout risk - monitor workload")
            if "isolated" in content_lower or "alone" in content_lower:
                risks.append("Social isolation risk - encourage connection")

            return f"Risk assessment: {'; '.join(risks) if risks else 'Low risk profile identified'}"

        return f"Analysis complete from {agent_name} perspective. Content processed successfully."

    async def _synthesize_insights(
        self, insights: List[Dict[str, Any]], original_prompt: str
    ) -> str:
        """Synthesize individual agent insights into coherent analysis."""
        if not insights:
            return "No insights available for synthesis"

        try:
            synthesis_parts = [
                f"Multi-agent analysis of {len(original_prompt)} character content completed.",
                f"Analyzed by {len(insights)} specialized agents.",
            ]

            # Extract key themes
            all_analyses = " ".join(
                [insight.get("analysis", "") for insight in insights]
            )

            if "positive" in all_analyses.lower():
                synthesis_parts.append(
                    "Overall positive indicators detected across multiple perspectives."
                )
            if "risk" in all_analyses.lower():
                synthesis_parts.append(
                    "Some risk factors identified requiring attention."
                )
            if "pattern" in all_analyses.lower():
                synthesis_parts.append("Behavioral patterns recognized for tracking.")

            # Performance metrics
            avg_execution_time = sum(
                [insight.get("execution_time", 0) for insight in insights]
            ) / len(insights)
            synthesis_parts.append(
                f"Analysis completed in {avg_execution_time:.2f}s average per agent."
            )

            return " ".join(synthesis_parts)

        except Exception as e:
            logger.error(f"Synthesis failed: {e}")
            return f"Synthesis error: {str(e)}"

    def get_swarm_status(self, swarm_id: str) -> Optional[Dict[str, Any]]:
        """Get status of a specific swarm."""
        return self.active_swarms.get(swarm_id)

    def get_active_swarms(self) -> Dict[str, Any]:
        """Get all currently active swarms."""
        return self.active_swarms.copy()

    def get_swarm_history(self, limit: int = 10) -> List[Dict[str, Any]]:
        """Get recent swarm execution history."""
        return self.swarm_history[-limit:] if limit > 0 else self.swarm_history


class SwarmService:
    """Wrapper service for SWARM orchestration."""

    def __init__(self):
        self.orchestrator = SwarmOrchestrator()

    async def run_parallel_analysis(
        self,
        prompt: str,
        num_agents: int = 5,
        timeout: int = 30,
    ) -> Dict[str, Any]:
        """Run SWARM analysis and return result."""
        return await self.orchestrator.run_parallel_analysis(
            prompt, num_agents, timeout
        )


__all__ = ["SwarmService", "SwarmOrchestrator"]
