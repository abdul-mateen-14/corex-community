//+------------------------------------------------------------------+
//|                                             CoreX MT5 Bridge.mq5 |
//|        Connects your MetaTrader 5 terminal to the CoreX trading  |
//|        panel. Polls the bridge endpoint for queued market orders |
//|        and executes them, reporting balance/equity/positions.    |
//|                                                                  |
//|  SETUP (once per account):                                       |
//|   1. Copy this file to  MQL5\Experts\  (File > Open Data Folder) |
//|   2. MetaEditor: open + Compile (F7)                             |
//|   3. MT5 > Tools > Options > Expert Advisors:                    |
//|      [x] Allow WebRequest for listed URL:                        |
//|          https://your-site-domain                                |
//|   4. Attach to ANY chart, set inputs:                            |
//|        BridgeURL = https://your-site/api/trade/bridge.php        |
//|        AccountID = <from the CoreX trade panel>                  |
//|        AccessKey = <from the CoreX trade panel>                  |
//|   5. Keep the terminal running — the panel shows it Online       |
//|      within a few seconds.                                       |
//+------------------------------------------------------------------+
#property copyright "CoreX Trading Terminal"
#property version   "1.13"
#property strict
#include <Trade\Trade.mqh>

input string BridgeURL  = "https://your-site/api/trade/bridge.php"; // bridge.php full URL
input string AccountID  = "mt5-xxxxxxxx";                           // Account ID (trade panel)
input string AccessKey  = "paste-access-key";                       // Access key (trade panel)
input int    PollSecs   = 3;    // Poll interval, seconds
input int    Deviation  = 20;   // Max slippage, points

CTrade trade;

//+------------------------------------------------------------------+
int OnInit()
{
   if (StringLen(AccountID) < 4 || StringLen(AccessKey) < 16)
   {
      Print("CoreX bridge: fill AccountID and AccessKey inputs (see the CoreX trade panel)");
      return INIT_PARAMETERS_INCORRECT;
   }
   trade.SetDeviationInPoints(Deviation);
   trade.SetAsyncMode(false);
   EventSetTimer(MathMax(1, PollSecs));
   Print("CoreX bridge v1.13 started for ", AccountID, " -> ", BridgeURL,
         " | allow this exact URL under Tools > Options > Expert Advisors > Allow WebRequest");
   if (AccountInfoInteger(ACCOUNT_TRADE_MODE) == ACCOUNT_TRADE_MODE_DEMO)
      Print("CoreX bridge: this is a DEMO account");
   if (!AccountInfoInteger(ACCOUNT_TRADE_ALLOWED))
      Print("CoreX bridge WARNING: trading is disabled on this account by the broker - orders will be rejected");
   if (!AccountInfoInteger(ACCOUNT_TRADE_EXPERT))
      Print("CoreX bridge WARNING: expert (EA) trading is not allowed for this account - ask the broker to enable it");
   if (!TerminalInfoInteger(TERMINAL_TRADE_ALLOWED))
      Print("CoreX bridge WARNING: the AutoTrading button in the toolbar is OFF - click it to allow order sending");
   if (!MQLInfoInteger(MQL_TRADE_ALLOWED))
      Print("CoreX bridge WARNING: 'Allow Algo Trading' is unticked for this EA - re-attach it with the checkbox enabled (Common tab)");
   return INIT_SUCCEEDED;
}

void OnDeinit(const int reason) { EventKillTimer(); }
void OnTick() { /* timer-driven */ }

//+------------------------------------------------------------------+
//| helpers                                                          |
//+------------------------------------------------------------------+
string JsonEscape(string s)
{
   StringReplace(s, "\\", "\\\\");
   StringReplace(s, "\"", "\\\"");
   StringReplace(s, "\n", " ");
   StringReplace(s, "\r", " ");
   return s;
}

// minimal JSON string/number field extractor (no external libs needed)
string JsonGet(const string json, const string field)
{
   string pat = "\"" + field + "\":";
   int p = StringFind(json, pat);
   if (p < 0) return "";
   p += StringLen(pat);
   int len = StringLen(json);
   if (p >= len) return "";
   if (StringGetCharacter(json, p) == '"')
   {
      p++;
      int e = p;
      while (e < len)
      {
         ushort c = StringGetCharacter(json, e);
         if (c == '"') break;
         if (c == '\\') e++;           // skip escaped char
         e++;
      }
      return StringSubstr(json, p, MathMin(e, len) - p);
   }
   int e2 = p;
   while (e2 < len)
   {
      ushort c = StringGetCharacter(json, e2);
      if (c == ',' || c == '}' || c == ']') break;
      e2++;
   }
   return StringSubstr(json, p, e2 - p);
}

bool HttpPost(const string url, const string payload, string &response)
{
   char data[];
   char result[];
   string resHeaders;
   string headers = "Content-Type: application/json\r\n";
   int n = StringToCharArray(payload, data, 0, -1, CP_UTF8);
   if (n <= 1) return false;
   ArrayResize(data, n - 1); // drop the terminating NUL (multi-byte safe)
   ResetLastError();
   int status = WebRequest("POST", url, headers, 8000, data, result, resHeaders);
   if (status == -1)
   {
      Print("CoreX bridge: WebRequest failed (err ", GetLastError(),
            "). Add your site URL under Tools > Options > Expert Advisors > Allow WebRequest.");
      return false;
   }
   response = CharArrayToString(result, 0, WHOLE_ARRAY, CP_UTF8);
   if (status != 200)
   {
      Print("CoreX bridge: HTTP ", status, " from the bridge - check the BridgeURL. Body: ",
            StringSubstr(response, 0, 140));
      return false;
   }
   if (StringSubstr(response, 0, 1) != "{")
   {
      Print("CoreX bridge: got a non-JSON answer instead of the bridge API - a host ",
            "protection/challenge page is intercepting MT5 requests (common on free ",
            "hosting). Fix: deploy tools/cloudflare-worker/mt5-bridge-worker.js (see ",
            "the README next to it) and point BridgeURL at the worker. Body: ",
            StringSubstr(response, 0, 140));
      return false;
   }
   return true;
}

//+------------------------------------------------------------------+
//| account snapshot -> poll request                                 |
//+------------------------------------------------------------------+
string Snapshot()
{
   string pos = "";
   int total = PositionsTotal();
   for (int i = 0; i < total; i++)
   {
      ulong ticket = PositionGetTicket(i);
      if (ticket == 0) continue;
      string sym = PositionGetString(POSITION_SYMBOL);
      long   ptype = PositionGetInteger(POSITION_TYPE);
      double vol = PositionGetDouble(POSITION_VOLUME);
      double op = PositionGetDouble(POSITION_PRICE_OPEN);
      double slp = PositionGetDouble(POSITION_SL);
      double tpp = PositionGetDouble(POSITION_TP);
      double profit = PositionGetDouble(POSITION_PROFIT);
      if (pos != "") pos += ",";
      // v1.13: sl/tp included so the chart can draw Entry/SL/TP lines
      pos += StringFormat("{\"ticket\":\"%I64u\",\"symbol\":\"%s\",\"type\":\"%s\",\"vol\":%s,\"open\":%s,\"sl\":%s,\"tp\":%s,\"profit\":%s}",
                          ticket, JsonEscape(sym),
                          (ptype == POSITION_TYPE_BUY ? "buy" : "sell"),
                          DoubleToString(vol, 2),
                          DoubleToString(op, 8),
                          DoubleToString(slp, 8),
                          DoubleToString(tpp, 8),
                          DoubleToString(profit, 2));
   }
   return StringFormat("{\"action\":\"poll\",\"id\":\"%s\",\"key\":\"%s\",\"balance\":%s,\"equity\":%s,\"broker\":\"%s\",\"login\":\"%I64d\",\"flags\":{\"mode\":%d,\"acct\":%d,\"expert\":%d,\"term\":%d,\"mql\":%d},\"positions\":[%s]}",
                       JsonEscape(AccountID), JsonEscape(AccessKey),
                       DoubleToString(AccountInfoDouble(ACCOUNT_BALANCE), 2),
                       DoubleToString(AccountInfoDouble(ACCOUNT_EQUITY), 2),
                       JsonEscape(AccountInfoString(ACCOUNT_COMPANY)),
                       AccountInfoInteger(ACCOUNT_LOGIN),
                       (int)AccountInfoInteger(ACCOUNT_TRADE_MODE),
                       (AccountInfoInteger(ACCOUNT_TRADE_ALLOWED) ? 1 : 0),
                       (AccountInfoInteger(ACCOUNT_TRADE_EXPERT) ? 1 : 0),
                       (TerminalInfoInteger(TERMINAL_TRADE_ALLOWED) ? 1 : 0),
                       (MQLInfoInteger(MQL_TRADE_ALLOWED) ? 1 : 0),
                       pos);
}

//+------------------------------------------------------------------+
//| report execution result back to the bridge                       |
//+------------------------------------------------------------------+
// v1.13: optional realized profit (closed P/L incl. swap + commission)
// appended to close reports so the panel can record trade results.
void Report(const string ref, const bool ok, const double ticket, const double price,
            const string err, const double profit = 0.0, const bool withProfit = false)
{
   string extra = withProfit ? StringFormat(",\"profit\":%s", DoubleToString(profit, 2)) : "";
   string payload = StringFormat("{\"action\":\"report\",\"id\":\"%s\",\"key\":\"%s\",\"ref\":\"%s\",\"ok\":%s,\"ticket\":\"%.0f\",\"price\":%s%s,\"error\":\"%s\"}",
                                 JsonEscape(AccountID), JsonEscape(AccessKey),
                                 JsonEscape(ref), (ok ? "true" : "false"),
                                 ticket, DoubleToString(price, 8), extra, JsonEscape(err));
   string resp;
   HttpPost(BridgeURL, payload, resp);
}

//+------------------------------------------------------------------+
//| execute a queued market order                                    |
//+------------------------------------------------------------------+
void ExecuteCommand(const string resp)
{
   string side   = JsonGet(resp, "side");
   string symbol = JsonGet(resp, "symbol");
   string ref    = JsonGet(resp, "ref");
   double lots   = StringToDouble(JsonGet(resp, "lots"));

   if (side != "buy" && side != "sell") return; // nothing to do
   if (StringLen(symbol) < 2 || lots <= 0)
   {
      Report(ref, false, 0, 0, "bad command fields");
      return;
   }
   if (!SymbolSelect(symbol, true))
   {
      Report(ref, false, 0, 0, "unknown symbol " + symbol);
      return;
   }
   // normalize volume to the broker's step / minimum
   double step = SymbolInfoDouble(symbol, SYMBOL_VOLUME_STEP);
   double vmin = SymbolInfoDouble(symbol, SYMBOL_VOLUME_MIN);
   double vmax = SymbolInfoDouble(symbol, SYMBOL_VOLUME_MAX);
   if (step > 0) lots = MathFloor(lots / step + 0.0000001) * step;
   if (lots < vmin) { Report(ref, false, 0, 0, "lots below broker minimum " + DoubleToString(vmin, 2)); return; }
   if (lots > vmax) lots = vmax;

   // optional SL / TP (absolute prices, 0 = none)
   double sl = StringToDouble(JsonGet(resp, "sl"));
   double tp = StringToDouble(JsonGet(resp, "tp"));
   if (sl < 0) sl = 0;
   if (tp < 0) tp = 0;

   // match the broker's allowed filling mode (avoids retcode 10030)
   trade.SetTypeFillingBySymbol(symbol);

   bool isBuy = (side == "buy");
   bool sent = isBuy ? trade.Buy(lots, symbol, 0.0, sl, tp, "CoreX " + ref)
                     : trade.Sell(lots, symbol, 0.0, sl, tp, "CoreX " + ref);
   if (sent && (trade.ResultRetcode() == TRADE_RETCODE_DONE || trade.ResultRetcode() == TRADE_RETCODE_PLACED))
      Report(ref, true, trade.ResultOrder(), trade.ResultPrice(), "");
   else
      Report(ref, false, 0, 0, "retcode " + (string)trade.ResultRetcode() + " " + trade.ResultRetcodeDescription());
}

//+------------------------------------------------------------------+
//| close an open position by ticket (queued from the panel)         |
//+------------------------------------------------------------------+
void CloseCommand(const string resp)
{
   string ref    = JsonGet(resp, "ref");
   double ticket = StringToDouble(JsonGet(resp, "ticket"));
   if (ticket <= 0)
   {
      Report(ref, false, 0, 0, "bad ticket");
      return;
   }
   string posSym = "";
   long   posId = 0;
   if (PositionSelectByTicket((ulong)ticket))
   {
      posSym = PositionGetString(POSITION_SYMBOL);
      posId  = (long)PositionGetInteger(POSITION_IDENTIFIER);
      trade.SetTypeFillingBySymbol(posSym);
   }
   if (trade.PositionClose((ulong)ticket))
   {
      // v1.13: realized result of the closed position (deals of this
      // position id: OUT deals carry profit + swap + commission)
      double realized = 0.0;
      if (posId > 0 && HistorySelectByPosition(posId))
      {
         int deals = HistoryDealsTotal();
         for (int i = 0; i < deals; i++)
         {
            ulong d = HistoryDealGetTicket(i);
            if (d == 0) continue;
            long entry = HistoryDealGetInteger(d, DEAL_ENTRY);
            if (entry == DEAL_ENTRY_OUT || entry == DEAL_ENTRY_INOUT || entry == DEAL_ENTRY_OUT_BY)
               realized += HistoryDealGetDouble(d, DEAL_PROFIT)
                         + HistoryDealGetDouble(d, DEAL_SWAP)
                         + HistoryDealGetDouble(d, DEAL_COMMISSION);
         }
      }
      Report(ref, true, ticket, trade.ResultPrice(), "", realized, true);
   }
   else
      Report(ref, false, ticket, 0, "close failed: " + (string)trade.ResultRetcode() + " " + trade.ResultRetcodeDescription());
}

//+------------------------------------------------------------------+
//| timer: poll the bridge                                           |
//+------------------------------------------------------------------+
void OnTimer()
{
   string resp;
   if (!HttpPost(BridgeURL, Snapshot(), resp)) return;
   if (JsonGet(resp, "type") == "close") { CloseCommand(resp); return; }
   string side = JsonGet(resp, "side");
   if (side == "buy" || side == "sell") ExecuteCommand(resp);
}
