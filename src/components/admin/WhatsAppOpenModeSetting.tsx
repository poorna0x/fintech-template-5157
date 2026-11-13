import { useEffect, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { toast } from 'sonner';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  getWhatsAppOpenMode,
  setWhatsAppOpenMode,
  type WhatsAppOpenMode,
} from '@/lib/devicePrefs';

/** Dashboard Settings: how this phone opens WhatsApp from the CRM. */
export default function WhatsAppOpenModeSetting() {
  const nativeApp = Capacitor.isNativePlatform();
  const [openMode, setOpenMode] = useState<WhatsAppOpenMode>('business');

  useEffect(() => {
    if (!nativeApp) return;
    void getWhatsAppOpenMode().then(setOpenMode);
  }, [nativeApp]);

  return (
    <div className="p-6 bg-muted/40 dark:bg-gray-800 rounded-lg border border-border dark:border-gray-700 space-y-3">
      <div>
        <h3 className="font-semibold text-foreground dark:text-white text-base sm:text-lg mb-2">
          Open WhatsApp on this phone
        </h3>
        <p className="text-sm sm:text-base text-muted-foreground dark:text-muted-foreground/70">
          This phone only. Business and clone uses the phone’s own sheet. The other choice lists
          WhatsApp, WhatsApp clone, WhatsApp Business, and WhatsApp Business clone.
          {nativeApp ? '' : ' Change this in the Admin app.'}
        </p>
      </div>
      <Label htmlFor="wa-open-mode" className="sr-only">
        Open WhatsApp on this phone
      </Label>
      <Select
        value={openMode}
        disabled={!nativeApp}
        onValueChange={(value) => {
          const mode: WhatsAppOpenMode = value === 'all' ? 'all' : 'business';
          setOpenMode(mode);
          void setWhatsAppOpenMode(mode).catch(() => {
            toast.error('Could not save Open WhatsApp on this phone');
          });
        }}
      >
        <SelectTrigger id="wa-open-mode" className="w-full bg-card">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="business">Business and clone</SelectItem>
          <SelectItem value="all">WhatsApp, clone, Business, and Business clone</SelectItem>
        </SelectContent>
      </Select>
    </div>
  );
}
