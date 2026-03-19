export interface Signal {
  id: string;
  customer: string | any;
  store: string | any;
  driver: string | any;
  placedAt: string | any;
  pickedUpAt: string | any;
  deliveredAt: string | any;
  delay: number | any;
  createdAt: string | any;
  platform?: string | any;
  paymentMethod?: string | any;
  glovoOrderId?: string | number | null | any;
  orderValue?: number | string | any;
  clientPhone?: string | any;
  driverPhone?: string | any;
  distance?: string | number | any;
  prepStart?: string | any;
  prepEnd?: string | any;
  courierTake?: string | any;
  prepDuration?: number | string | any;
  waitDuration?: number | string | any;
}
