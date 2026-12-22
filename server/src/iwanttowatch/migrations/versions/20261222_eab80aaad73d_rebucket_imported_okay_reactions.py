"""rebucket_imported_okay_reactions

Revision ID: eab80aaad73d
Revises: 2371f4678a20
Create Date: 2026-12-22 19:52:31.276036
"""

from alembic import op

revision = "eab80aaad73d"
down_revision = "2371f4678a20"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        """
        UPDATE user_titles
        SET reaction = 'okay'
        WHERE source != 'app'
          AND rating IS NOT NULL
          AND rating >= 5.5
          AND rating < 7.0
        """
    )


def downgrade() -> None:
    op.execute(
        """
        UPDATE user_titles
        SET reaction = CASE
            WHEN rating >= 6.0 THEN 'liked'
            ELSE 'disliked'
        END
        WHERE source != 'app'
          AND reaction = 'okay'
          AND rating IS NOT NULL
        """
    )
