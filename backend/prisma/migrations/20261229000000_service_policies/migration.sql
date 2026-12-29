ALTER TABLE "CancellationPolicyTier" ADD COLUMN "serviceType" TEXT NOT NULL DEFAULT '*';
ALTER TABLE "PromoCode" ADD COLUMN "serviceTypes" TEXT[] DEFAULT ARRAY[]::TEXT[];
CREATE TABLE "WaitingTimeRule" (
    "serviceType" TEXT NOT NULL,
    "flightMin" INTEGER NOT NULL,
    "airportMin" INTEGER NOT NULL,
    "stationMin" INTEGER NOT NULL,
    "urgentMin" INTEGER NOT NULL,
    "otherMin" INTEGER NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WaitingTimeRule_pkey" PRIMARY KEY ("serviceType")
);
