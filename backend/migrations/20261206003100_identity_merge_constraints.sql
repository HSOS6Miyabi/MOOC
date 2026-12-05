ALTER TABLE evaluation_assignments
    ALTER CONSTRAINT evaluation_assignments_assessment_id_reviewer_id_fkey
    DEFERRABLE INITIALLY IMMEDIATE;
