CREATE TABLE "AdminNoticeRead" (
    "adminId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "readAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AdminNoticeRead_pkey" PRIMARY KEY ("adminId","kind","itemId")
);
ALTER TABLE "AdminNoticeRead" ADD CONSTRAINT "AdminNoticeRead_adminId_fkey" FOREIGN KEY ("adminId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
