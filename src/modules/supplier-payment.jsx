// Supplier payment: same screen as the customer one; everything is saved by the server.
import { PaymentModule } from "./customer-payment.jsx";

export function SupplierPaymentModule() { return <PaymentModule kind="supplier"/>; }
