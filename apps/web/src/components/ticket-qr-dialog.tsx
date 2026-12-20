import { QrCode } from 'lucide-react'
import { QRCodeSVG } from 'qrcode.react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { Ticket } from '@/lib/api'
import { seatLabel } from '@/lib/format'

export function TicketQrDialog({ ticket, showName }: { ticket: Ticket; showName: string }) {
  const { qrPayload } = ticket
  const label = seatLabel(ticket)
  if (typeof qrPayload !== 'string' || !/^seathold:v1:[A-Za-z0-9_-]{43}$/.test(qrPayload)) {
    return <span className="text-xs text-muted-foreground">QR-code unavailable</span>
  }

  return <Dialog>
    <Tooltip>
      <TooltipTrigger asChild>
        <DialogTrigger asChild>
          <Button type="button" variant="outline" size="icon" className="size-11"
            aria-label={`reveal QR-code — ${label}`}>
            <QrCode aria-hidden="true" />
          </Button>
        </DialogTrigger>
      </TooltipTrigger>
      <TooltipContent>reveal QR-code</TooltipContent>
    </Tooltip>
    <DialogContent showCloseButton={false}
      className="flex h-dvh max-h-dvh max-w-none flex-col overflow-y-auto rounded-none p-6 sm:max-w-none md:h-auto md:max-h-[calc(100dvh-2rem)] md:w-[calc(100%-2rem)] md:max-w-lg md:rounded-xl">
      <div className="my-auto grid gap-6 text-center">
        <DialogHeader className="items-center">
          <DialogTitle className="text-xl">Your ticket</DialogTitle>
          <DialogDescription className="break-words">{showName} · {label}</DialogDescription>
          <Badge className="bg-emerald-100 text-emerald-800" variant="secondary">Confirmed</Badge>
        </DialogHeader>
        <QRCodeSVG value={qrPayload} size={288} marginSize={4} level="M"
          title={`Ticket QR code for ${label}`} className="mx-auto block h-auto w-full max-w-72" />
        <DialogClose asChild>
          <Button variant="outline" size="lg" className="h-11 w-full">Close</Button>
        </DialogClose>
      </div>
    </DialogContent>
  </Dialog>
}
