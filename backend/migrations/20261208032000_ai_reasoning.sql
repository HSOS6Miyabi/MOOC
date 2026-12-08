ALTER TABLE ai_model_providers ADD COLUMN protocol text NOT NULL DEFAULT 'chat_completions' CHECK (protocol IN ('chat_completions','responses'));
ALTER TABLE ai_model_providers ADD COLUMN reasoning_style text NOT NULL DEFAULT 'auto' CHECK (reasoning_style IN ('auto','openai','deepseek','compatible','dashscope','legacy'));
ALTER TABLE ai_messages ADD COLUMN reasoning text NOT NULL DEFAULT '';
