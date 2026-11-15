"""Initial Python schema, for a NEW PostgreSQL database only."""
from importlib.resources import files
from alembic import op

revision = "0001_initial"
down_revision = None
branch_labels = None
depends_on = None


def upgrade():
    op.get_bind().exec_driver_sql(files("uniexam").joinpath("schema.sql").read_text(encoding="utf-8"))


def downgrade():
    raise RuntimeError("Baseline contains exam data; restore a verified backup instead of dropping it automatically")
