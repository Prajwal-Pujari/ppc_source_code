-- V44: Support multi-machine assignment & split production quantities per operation
ALTER TABLE po_line_item_operations
    ADD COLUMN IF NOT EXISTS allocated_quantity INTEGER;

ALTER TABLE gauge_operations
    ADD COLUMN IF NOT EXISTS allocated_quantity INTEGER;
