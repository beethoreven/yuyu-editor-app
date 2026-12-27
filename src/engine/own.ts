/** 使用者自己匯入的字型和濾鏡的 id。別人給的專案檔可能寫任何名稱，不是這個格式的一律不登記，才不會蓋掉內建的。 */
export const isOwn = (id: string): boolean => /^own-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id);
