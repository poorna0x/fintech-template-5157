package com.hydrogenro.technician;

import android.content.Context;
import android.net.Uri;
import com.getcapacitor.Plugin;
import com.getcapacitor.annotation.CapacitorPlugin;

/** "Open WhatsApp" (window.open wa.me) → system chooser with every WhatsApp app. */
@CapacitorPlugin(name = "WhatsAppLink")
public class WhatsAppLinkPlugin extends Plugin {

    @Override
    public Boolean shouldOverrideLoad(Uri url) {
        if (!WhatsAppOpener.isWhatsAppLink(url)) return null;
        Context ctx = getActivity() != null ? getActivity() : getContext();
        if (ctx == null) return null;
        return WhatsAppOpener.open(ctx, url) ? Boolean.TRUE : null;
    }
}
