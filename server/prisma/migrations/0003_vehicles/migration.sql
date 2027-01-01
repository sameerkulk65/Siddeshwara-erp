CREATE TYPE "VehicleType" AS ENUM ('LORRY', 'MINI_TRUCK', 'TEMPO', 'PICKUP', 'THREE_WHEELER', 'TWO_WHEELER');

CREATE TABLE "Vehicle" (
    "id" SERIAL NOT NULL,
    "number" TEXT NOT NULL,
    "type" "VehicleType" NOT NULL,
    "make" TEXT,
    "capacityKg" INTEGER,
    "warehouseId" INTEGER NOT NULL,
    "driverName" TEXT,
    "driverPhone" TEXT,
    "insuranceExpiry" DATE,
    "fitnessExpiry" DATE,
    "permitExpiry" DATE,
    "pucExpiry" DATE,
    "active" BOOLEAN NOT NULL DEFAULT true,
    CONSTRAINT "Vehicle_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Vehicle_number_key" ON "Vehicle"("number");
ALTER TABLE "Vehicle" ADD CONSTRAINT "Vehicle_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "Warehouse"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
