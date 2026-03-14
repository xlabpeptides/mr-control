export interface Signal {
  id: string;
  customer: string;
  store: string;
  driver: string;
  placedAt: string;
  pickedUpAt: string;
  deliveredAt: string;
  delay: number;
  createdAt: string;
  platform?: string;
  paymentMethod?: string;
  glovoOrderId?: string | null | number;
  orderValue?: number;
  clientPhone?: string;
  driverPhone?: string;
  distance?: string | number;
}
