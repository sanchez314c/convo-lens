// Shared type definitions
export interface Conversation {
  id: string;
  title: string;
  source: 'claude' | 'chatgpt';
  messageCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface Message {
  id: string;
  conversationId: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: string;
}

export interface AnalysisResult {
  conversationId: string;
  sentiment: SentimentData;
  skills: SkillData[];
  achievements: AchievementData[];
}

export interface SentimentData {
  label: 'positive' | 'negative' | 'neutral';
  score: number;
}

export interface SkillData {
  skill: string;
  category: string;
  count: number;
  confidence: number;
}

export interface AchievementData {
  text: string;
  actionVerb: string;
  impact: string;
  sentimentScore: number;
}

export interface SearchResult {
  messageId: string;
  content: string;
  score: number;
  conversationId: string;
}

export interface ImportProgress {
  current: number;
  total: number;
  stage: string;
  message: string;
}

export interface AppInfo {
  version: string;
  electron: string;
  node: string;
  platform: string;
  pythonServiceUrl: string;
}
