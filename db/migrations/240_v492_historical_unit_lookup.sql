-- Migration 213 changed the normalization used by this expression index.
-- Refresh keys for existing rows without rewriting the archived documents.
REINDEX INDEX public.historical_movement_normalized_unit;
