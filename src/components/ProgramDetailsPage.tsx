import React from 'react';
import { ArrowLeft, FileText } from 'lucide-react';
import { soundFx } from '../utils/audio';

const BRAND_GRADIENT = 'linear-gradient(135deg, #5F69EF 0%, #417CF4 35%, #3A81F5 65%, #20A5AC 100%)';

interface ProgramDetailsPageProps {
  onBack: () => void;
}

export const ProgramDetailsPage: React.FC<ProgramDetailsPageProps> = ({ onBack }) => {
  return (
    <div
      id="program-details-full-page"
      className="w-full max-w-2xl mx-auto space-y-4 pb-12 animate-in fade-in duration-200"
    >
      {/* Top Navigation Bar with Back Button, Section Icon, and Page Title */}
      <div className="flex items-center justify-between py-1 gap-2">
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            id="program-details-back-btn"
            onClick={() => {
              soundFx.playClick();
              onBack();
            }}
            className="p-1.5 rounded-xl text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition-colors cursor-pointer"
            title="Back to Profile"
            aria-label="Back to Profile"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>

          <div className="flex items-center gap-2">
            <div
              className="w-7 h-7 rounded-lg flex items-center justify-center text-white shadow-xs shrink-0 -ml-0.5"
              style={{ background: BRAND_GRADIENT }}
            >
              <FileText className="w-3.5 h-3.5 text-white" />
            </div>
            <h1 className="text-lg sm:text-xl font-black text-slate-900 tracking-tight">
              Program Details
            </h1>
          </div>
        </div>
      </div>

      {/* Main Content Card */}
      <div
        id="referral-program-details-panel"
        className="rounded-2xl border border-slate-200/90 bg-white p-4 sm:p-5 shadow-sm space-y-3 text-xs text-slate-700"
        style={{ backgroundColor: '#FFFFFF' }}
      >
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          {/* Program A */}
          <div className="bg-white rounded-xl border border-slate-200 p-3.5 space-y-1.5">
            <div className="font-black text-slate-900 text-xs">
              A. डिपॉजिट रेफरल रिवॉर्ड
            </div>
            <ul className="text-[11px] text-slate-700 leading-relaxed space-y-1 list-disc pl-4">
              <li>प्रस्तावित रिवॉर्ड: 10%</li>
              <li>स्थिति: कानूनी समीक्षा पूरी होने तक बंद</li>
              <li>फिलहाल कोई रिवॉर्ड जारी नहीं किया जा रहा है।</li>
            </ul>
          </div>

          {/* Program B */}
          <div className="bg-white rounded-xl border border-slate-200 p-3.5 space-y-1.5">
            <div className="font-black text-slate-900 text-xs">
              B. फिक्स्ड रेफरल बोनस
            </div>
            <ul className="text-[11px] text-slate-700 leading-relaxed space-y-1 list-disc pl-4">
              <li>प्रस्तावित बोनस: ₹50</li>
              <li>स्थिति: कानूनी समीक्षा पूरी होने तक बंद</li>
              <li>प्रत्येक योग्य रेफरल पर केवल एक बार बोनस मिलेगा।</li>
            </ul>
          </div>
        </div>

        <div className="bg-white rounded-xl border border-slate-200 p-3.5 space-y-1.5">
          <div className="font-black text-slate-900 text-xs">
            पात्रता और नियम
          </div>
          <ul className="text-[11px] text-slate-700 leading-relaxed space-y-1 list-disc pl-4">
            <li>अपने ही रेफरल पर रिवॉर्ड नहीं मिलेगा।</li>
            <li>डुप्लीकेट अकाउंट योग्य नहीं होंगे।</li>
            <li>संदिग्ध गतिविधि पर रिवॉर्ड नहीं मिलेगा।</li>
            <li>असफल या रिफंड हुए डिपॉजिट पर रिवॉर्ड नहीं मिलेगा।</li>
          </ul>
        </div>
      </div>
    </div>
  );
};
