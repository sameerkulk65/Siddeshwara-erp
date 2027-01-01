/** "ka-28 ab 1234" and "KA28AB1234" are the same vehicle. */
export const vehicleNumber = (v: string) => v.toUpperCase().replace(/[^A-Z0-9]/g, '');
