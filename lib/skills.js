'use strict';

// ---------------------------------------------------------------------------
// SkillExtractor — Extracts technical and soft skills from conversation
// messages using regex pattern matching across 14 categories.
// Ported from mind-sight's skill_extractor.py
// ---------------------------------------------------------------------------

const SKILL_PATTERNS = {
  programming: [
    'python', 'javascript', 'typescript', 'java(?!script)', 'c\\+\\+', 'c#',
    '\\bgo\\b', 'golang', 'rust', 'php', 'ruby', 'swift', 'kotlin', 'scala',
    'perl', '\\br\\b', 'matlab', 'julia', 'haskell', 'elixir', 'clojure',
    'lua', 'dart', 'zig', 'mojo', 'cuda', 'opencl', 'assembly', 'fortran',
    'cobol', 'erlang', 'f#', 'ocaml', 'nim', 'crystal', 'v\\s*lang',
    'solidity', 'vyper', 'move',
  ],

  'ai-ml': [
    'machine\\s*learning', 'deep\\s*learning', 'artificial\\s*intelligence',
    '\\bai\\b', '\\bml\\b', 'neural\\s*network', 'supervised\\s*learning',
    'unsupervised\\s*learning', 'reinforcement\\s*learning',
    'transfer\\s*learning', 'federated\\s*learning', 'feature\\s*engineering',
    'model\\s*training', 'hyperparameter\\s*tuning', 'attention\\s*mechanism',
    'transformer', 'autoencoder', '\\bcnn\\b', 'convolutional', '\\brnn\\b',
    'recurrent', '\\blstm\\b', '\\bgru\\b', 'graph\\s*neural', '\\bgnn\\b',
  ],

  'genai-llm': [
    'large\\s*language\\s*model', '\\bllm\\b', 'generative\\s*ai',
    'gen\\s*-?\\s*ai', '\\bgpt\\b', 'chatgpt', 'claude', 'gemini', 'llama',
    'mistral', 'mixtral', 'falcon', 'bert', 'roberta', 'prompt\\s*engineering',
    'chain\\s*-?\\s*of\\s*-?\\s*thought', 'retrieval\\s*augmented', '\\brag\\b',
    'fine\\s*-?\\s*tuning', '\\blora\\b', '\\bqlora\\b', 'peft', 'rlhf',
    'langchain', 'llamaindex', 'vector\\s*database',
  ],

  nlp: [
    '\\bnlp\\b', 'natural\\s*language\\s*processing', 'sentiment\\s*analysis',
    'named\\s*entity\\s*recognition', '\\bner\\b', 'text\\s*classification',
    'question\\s*answering', '\\bqa\\b', 'machine\\s*translation',
    'summarization', 'text\\s*generation', 'spacy', 'nltk', 'hugging\\s*face',
    'transformers', 'word2vec', 'glove', 'sentence\\s*transformer',
  ],

  'computer-vision': [
    'computer\\s*vision', '\\bcv\\b', 'image\\s*processing', 'object\\s*detection',
    'image\\s*segmentation', 'pose\\s*estimation', 'facial\\s*recognition',
    'ocr', 'optical\\s*character', 'opencv', 'yolo', 'torchvision',
    'stable\\s*diffusion',
  ],

  'data-science': [
    'data\\s*science', 'data\\s*analysis', 'data\\s*visualization',
    'data\\s*engineering', 'data\\s*pipeline', 'etl', 'data\\s*warehouse',
    'exploratory\\s*data\\s*analysis', '\\beda\\b', 'statistical\\s*analysis',
    'regression', 'classification', 'clustering', 'pca', 'time\\s*series',
    'forecasting', 'anomaly\\s*detection',
  ],

  'ml-frameworks': [
    'tensorflow', 'pytorch', 'keras', 'jax', 'scikit\\s*-?\\s*learn',
    'sklearn', 'xgboost', 'lightgbm', 'catboost', 'pandas', 'numpy',
    'scipy', 'matplotlib', 'seaborn', 'plotly', 'streamlit', 'gradio',
    'jupyter',
  ],

  mlops: [
    'mlops', 'model\\s*deployment', 'model\\s*serving', 'kubeflow', 'airflow',
    'prefect', 'dagster', 'mlflow', 'wandb', 'tensorboard', 'triton',
  ],

  'web-mobile': [
    '\\breact\\b', 'react\\s*native', '\\bvue\\b', 'angular', 'svelte',
    'next\\.?js', 'nuxt', 'remix', 'node\\.?js', 'deno', 'bun', 'express',
    'fastify', 'django', 'flask', 'fastapi', 'spring\\s*boot', 'electron',
    'pwa',
  ],

  'devops-cloud': [
    '\\baws\\b', 'azure', '\\bgcp\\b', 'docker', 'kubernetes', '\\bk8s\\b',
    'helm', 'terraform', 'ansible', 'ci\\s*[/\\-]?\\s*cd', '\\bgit\\b',
    'github', 'jenkins', 'argocd', 'devops', 'linux', '\\bbash\\b', 'nginx',
    'traefik',
  ],

  database: [
    '\\bsql\\b', 'mysql', 'postgresql', 'postgres', 'mongodb', 'redis',
    'elasticsearch', 'faiss', 'pinecone', 'weaviate', 'prisma', 'drizzle',
    'sequelize', 'sqlalchemy',
  ],

  security: [
    'cyber\\s*security', 'application\\s*security', 'penetration\\s*testing',
    'owasp', 'encryption', 'cryptography', 'oauth', 'jwt', 'zero\\s*trust',
    'ai\\s*safety', 'model\\s*security',
  ],

  'big-data': [
    'big\\s*data', '\\bspark\\b', 'pyspark', 'hadoop', 'hive', 'kafka',
    'pulsar', 'kinesis', 'flink', 'beam',
  ],

  'soft-skills': [
    'leadership', 'team\\s*lead', 'management', 'agile', 'scrum',
    'communication', 'presentation', 'problem\\s*solving', 'critical\\s*thinking',
    'teamwork', 'mentoring',
  ],
};

const NORMALIZATION_MAP = new Map([
  ['nodejs',                   'node.js'],
  ['nextjs',                   'next.js'],
  ['react.js',                 'react'],
  ['reactjs',                  'react'],
  ['vue.js',                   'vue'],
  ['vuejs',                    'vue'],
  ['sklearn',                  'scikit-learn'],
  ['k8s',                      'kubernetes'],
  ['postgres',                 'postgresql'],
  ['mongo',                    'mongodb'],
  ['fullstack',                'full-stack'],
  ['machine learning',         'machine-learning'],
  ['deep learning',            'deep-learning'],
  ['data science',             'data-science'],
  ['natural language processing', 'nlp'],
  ['computer vision',          'computer-vision'],
  ['ci/cd',                    'ci-cd'],
  ['gen ai',                   'genai'],
  ['gen-ai',                   'genai'],
  ['large language model',     'llm'],
]);

class SkillExtractor {
  /**
   * @param {object} db - Database interface; must expose `getConversation(id)`
   *                      and `saveSkillsBatch(convId, skills)`.
   */
  constructor(db) {
    this._db = db;
    this._processing = false;

    // Compile each category's patterns into a single RegExp with word
    // boundaries and the case-insensitive flag.
    this._patterns = new Map();
    for (const [category, patterns] of Object.entries(SKILL_PATTERNS)) {
      const source = patterns.map(p => `(?:${p})`).join('|');
      this._patterns.set(category, new RegExp(`\\b(?:${source})\\b`, 'gi'));
    }

    this._normalization = NORMALIZATION_MAP;
  }

  // -------------------------------------------------------------------------
  // _normalize(skill) → string
  // Applies the normalization map, lowercases, replaces spaces with hyphens.
  // -------------------------------------------------------------------------
  _normalize(skill) {
    let normalized = skill.toLowerCase().trim();
    // Collapse internal whitespace so multi-word keys in the map match cleanly.
    normalized = normalized.replace(/\s+/g, ' ');
    if (this._normalization.has(normalized)) {
      normalized = this._normalization.get(normalized);
    }
    // Replace remaining spaces with hyphens for canonical form.
    normalized = normalized.replace(/\s+/g, '-');
    return normalized;
  }

  // -------------------------------------------------------------------------
  // extractFromText(text) → Map<string, { category: string, frequency: number }>
  // Scans text against all category patterns.
  // -------------------------------------------------------------------------
  extractFromText(text) {
    if (!text || typeof text !== 'string') return new Map();

    /** @type {Map<string, { category: string, frequency: number }>} */
    const skills = new Map();

    for (const [category, regex] of this._patterns) {
      // Reset lastIndex so re-use across calls is safe.
      regex.lastIndex = 0;
      let match;
      while ((match = regex.exec(text)) !== null) {
        const raw = match[0];
        const normalized = this._normalize(raw);
        if (skills.has(normalized)) {
          skills.get(normalized).frequency += 1;
        } else {
          skills.set(normalized, { category, frequency: 1 });
        }
      }
    }

    return skills;
  }

  // -------------------------------------------------------------------------
  // _computeConfidence(freq, maxFreq) → number
  // min(1.0, (freq / maxFreq) * 0.7 + 0.3)
  // -------------------------------------------------------------------------
  _computeConfidence(freq, maxFreq) {
    if (maxFreq === 0) return 0.3;
    return Math.min(1.0, (freq / maxFreq) * 0.7 + 0.3);
  }

  // -------------------------------------------------------------------------
  // async runPostImport(convIds) → { analyzed: number, conversations: number, totalSkills: number }
  // For each convId: get conversation, extract skills from ALL messages text
  // combined, compute confidences, call db.saveSkillsBatch(convId, skills).
  // -------------------------------------------------------------------------
  async runPostImport(convIds) {
    if (this._processing) {
      throw new Error('SkillExtractor is already processing');
    }

    this._processing = true;
    let analyzed = 0;
    let totalSkills = 0;

    try {
      for (const convId of convIds) {
        const conversation = await this._db.getConversation(convId);
        if (!conversation) continue;

        // Combine text from all messages in the conversation.
        const messages = conversation.messages || [];
        const combinedText = messages
          .map(m => (typeof m === 'string' ? m : (m.text || m.content || '')))
          .join(' ');

        const extracted = this.extractFromText(combinedText);

        if (extracted.size === 0) {
          analyzed++;
          continue;
        }

        // Compute max frequency for confidence scaling.
        let maxFreq = 0;
        for (const { frequency } of extracted.values()) {
          if (frequency > maxFreq) maxFreq = frequency;
        }

        // Build the skills payload for persistence.
        const skills = [];
        for (const [skill, { category, frequency }] of extracted) {
          skills.push({
            skill,
            category,
            frequency,
            confidence: this._computeConfidence(frequency, maxFreq),
          });
        }

        await this._db.saveSkillsBatch(convId, skills);

        analyzed++;
        totalSkills += skills.length;
      }
    } finally {
      this._processing = false;
    }

    return {
      analyzed,
      conversations: convIds.length,
      totalSkills,
    };
  }

  // -------------------------------------------------------------------------
  // isProcessing() → boolean
  // -------------------------------------------------------------------------
  isProcessing() {
    return this._processing;
  }
}

module.exports = SkillExtractor;
