CREATE TABLE "TemporaryAccess" (
    "id" TEXT NOT NULL,
    "targetUserId" TEXT NOT NULL,
    "adminId" TEXT NOT NULL,
    "appRole" "UserRole" NOT NULL,
    "loginEmail" TEXT NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "impersonationSessionId" TEXT NOT NULL,
    "readOnly" BOOLEAN NOT NULL DEFAULT true,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "lastUsedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TemporaryAccess_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "TemporaryAccess_loginEmail_key" ON "TemporaryAccess"("loginEmail");
CREATE UNIQUE INDEX "TemporaryAccess_impersonationSessionId_key" ON "TemporaryAccess"("impersonationSessionId");
CREATE INDEX "TemporaryAccess_targetUserId_createdAt_idx" ON "TemporaryAccess"("targetUserId", "createdAt");
ALTER TABLE "TemporaryAccess" ADD CONSTRAINT "TemporaryAccess_targetUserId_fkey" FOREIGN KEY ("targetUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
