import { useAccounts } from "@/lib/accounts-store";
import type { AccountId, AccountKind, ReceiptDetails } from "@/lib/data";
import { formatVnd } from "@/lib/format";

const PAYMENT_LABEL: Record<AccountKind, string> = { cash: "Tiền mặt", ewallet: "Ví điện tử", bank: "Chuyển khoản" };

/** "2026-10-09" -> "09/10/2026" (how Vietnamese receipts print it) */
const printedDate = (iso: string) => iso.split("-").reverse().join("/");

/**
 * A printed-receipt look-alike built from the details we have, for receipts whose original
 * image isn't stored. It is a reconstruction, not the real photo, and is labelled as such by the caller.
 */
export default function ReceiptPaper({
  merchant,
  date,
  account,
  total,
  details,
}: {
  merchant: string;
  date: string;
  account: AccountId;
  total: number;
  details?: ReceiptDetails;
}) {
  const { accounts } = useAccounts();
  const kind = accounts.find((a) => a.id === account)?.kind;
  const items = details?.items ?? [];
  return (
    <div
      className="mx-auto w-full max-w-[320px] rounded-sm border border-ink-200 bg-white px-5 py-6 font-mono text-[12px] leading-5 text-ink-800 shadow-[0_2px_10px_rgba(15,23,42,0.08)]"
      aria-label={`Receipt from ${merchant}`}
    >
      <p className="text-center text-sm font-bold uppercase tracking-wide">{merchant}</p>
      {details?.address && <p className="mt-0.5 text-center text-ink-600">{details.address}</p>}
      <p className="mt-3 text-center font-bold">HÓA ĐƠN BÁN HÀNG</p>
      <p className="mt-1 text-center text-ink-600">
        Ngày: {printedDate(date)}
        {details?.time ? ` · ${details.time}` : ""}
      </p>
      {details?.number && <p className="text-center text-ink-600">Số HĐ: {details.number}</p>}

      {items.length > 0 && (
        <div className="mt-3 border-t border-dashed border-ink-300 pt-2">
          <p className="font-bold">Tên món · SL · Đơn giá · Thành tiền</p>
          {items.map((it, i) => (
            <div key={i} className="mt-1.5">
              <p>{it.name}</p>
              <p className="text-ink-600">
                {it.quantity} × {it.unitPrice !== null ? formatVnd(it.unitPrice) : "—"} = {formatVnd(it.total)}
              </p>
            </div>
          ))}
        </div>
      )}

      <div className="mt-3 space-y-0.5 border-t border-dashed border-ink-300 pt-2">
        {details?.subtotal != null && <p>Tạm tính: {formatVnd(details.subtotal)}</p>}
        {details?.tax != null && <p>Thuế (đã gồm trong giá): {formatVnd(details.tax)}</p>}
        {details?.discount != null && <p>Giảm giá: {formatVnd(details.discount)}</p>}
        <p className="pt-1 text-[13px] font-bold">TỔNG CỘNG: {formatVnd(total)}</p>
        <p>Thanh toán: {kind ? PAYMENT_LABEL[kind] : "—"}</p>
      </div>
      <p className="mt-4 text-center text-ink-600">Cảm ơn quý khách. Hẹn gặp lại!</p>
    </div>
  );
}
