//==============================================================================
// key_scan : 4x4 diode-less matrix keyboard scanner
//------------------------------------------------------------------------------
// Scan      : one clock per beat, 4 beats per row, 16 beats per round.
//             Rows are driven low one at a time (others high); columns are
//             sampled on the LAST beat (beat 3) of each row, low == closed.
//             Key number k = row*4 + col.
// Debounce  : a key flips only after 3 consecutive round readings that
//             differ from its current state (flip on the 3rd such round).
// Ghost     : if the four corners of any 2 rows x 2 cols rectangle are all
//             read closed in one round, the four corner keys keep their old
//             state and the debounce counters do not advance for that round,
//             until the rectangle breaks apart.
// Events    : every state flip is emitted as press/release + key number on
//             valid/ready; valid stays asserted until handshake. Scanning
//             never stops when ready is low. Backlogged flips are reported
//             smallest key number first; per key the flips are compressed:
//               - net state changed        -> one event (new direction)
//               - returned to same state   -> one press + one release pair
//
// Synthesis : single clock, synchronous reset, fully assigned comb logic
//             (no latches). Flip-flop budget: 128 bits (<= 140).
//==============================================================================
module key_scan (
    input  wire        clk,          // system clock, single clock domain
    input  wire        rst_n,        // synchronous active-low reset

    output wire [3:0]  row_drive,    // row lines, one-hot low (0 = driven low)
    input  wire [3:0]  col_sense,    // column lines, low == key closed

    input  wire        ready,        // consumer can accept an event
    output reg         ev_valid,     // event handshake valid (held until ready)
    output reg         ev_kind,      // 1 = press, 0 = release
    output reg  [3:0]  ev_key,       // key number 0..15

    output reg  [5:0]  round_cnt,    // current round counter (0..63, wraps)
    output wire [1:0]  scan_beat,    // beat inside the current row (0..3)
    output reg  [15:0] key_state,    // debounced key state, bit k: 1 = pressed
    output wire [15:0] ghost_mask    // 1 = key frozen by a ghost rectangle
);

    //--------------------------------------------------------------------------
    // Local parameters
    //--------------------------------------------------------------------------
    localparam [1:0] PEND_NONE = 2'd0, // no buffered event
                     PEND_ONE  = 2'd1, // one event, direction = pend_dir[k]
                     PEND_TWO  = 2'd2; // two events (pend_dir then its opposite)
    localparam       PRESS     = 1'b1;
    localparam       RELEASE   = 1'b0;

    integer r1, r2, c1, c2, k;

    //--------------------------------------------------------------------------
    // Scan timing: 16 beats / round, 4 beats / row
    //--------------------------------------------------------------------------
    reg [3:0] beat_cnt;          // beat inside round 0..15
    wire [1:0] row_idx  = beat_cnt[3:2];
    wire [1:0] col_beat = beat_cnt[1:0];
    wire       sample_strobe = (col_beat == 2'd3); // last beat of a row
    wire       round_start   = (beat_cnt == 4'd0);

    assign scan_beat = col_beat;
    assign row_drive = ~(4'b0001 << row_idx);     // combinational row decode

    //--------------------------------------------------------------------------
    // Per-key storage
    //   raw_q[k]     : last sampled level (1 = closed)
    //   deb_cnt[k]   : consecutive-different-round counter 0..2
    //   pend_slot[k] : compressed buffered event count / state
    //   pend_dir[k]  : direction of the first buffered event
    //--------------------------------------------------------------------------
    reg [15:0] raw_q;
    reg [31:0] deb_cnt;        // 2 bits per key
    reg [31:0] pend_slot;      // 2 bits per key
    reg [15:0] pend_dir;       // 1 bit  per key

    //--------------------------------------------------------------------------
    // Ghost rectangle detection (pure combinational on the sampled round)
    // A key is ghosted iff it is a corner of some 2x2 rectangle whose four
    // sampled intersections are all closed.
    //--------------------------------------------------------------------------
    reg [15:0] ghost_comb;
    always @(*) begin
        ghost_comb = 16'd0;
        for (r1 = 0; r1 < 4; r1 = r1 + 1) begin
            for (r2 = r1 + 1; r2 < 4; r2 = r2 + 1) begin
                for (c1 = 0; c1 < 4; c1 = c1 + 1) begin
                    for (c2 = c1 + 1; c2 < 4; c2 = c2 + 1) begin
                        if (raw_q[r1*4+c1] && raw_q[r1*4+c2] &&
                            raw_q[r2*4+c1] && raw_q[r2*4+c2]) begin
                            ghost_comb[r1*4+c1] = 1'b1;
                            ghost_comb[r1*4+c2] = 1'b1;
                            ghost_comb[r2*4+c1] = 1'b1;
                            ghost_comb[r2*4+c2] = 1'b1;
                        end
                    end
                end
            end
        end
    end
    assign ghost_mask = ghost_comb;

    //--------------------------------------------------------------------------
    // Smallest key with a buffered event (priority encoder, combinational)
    //--------------------------------------------------------------------------
    reg [3:0] head_key;
    reg       head_pending;
    always @(*) begin
        head_key     = 4'd0;
        head_pending = 1'b0;
        for (k = 15; k >= 0; k = k - 1) begin
            if (pend_slot[2*k +: 2] != PEND_NONE) begin
                head_key     = k[3:0];
                head_pending = 1'b1;
            end
        end
    end

    //--------------------------------------------------------------------------
    // Round-start flip decision (combinational on last round's samples)
    //   ghosted corner : frozen, no counting, no flip
    //   reading agrees : counter cleared
    //   reading differs: 1st/2nd round count up, 3rd round flips
    //--------------------------------------------------------------------------
    reg [15:0] flip_now;
    reg [15:0] flip_dir;
    always @(*) begin
        for (k = 0; k < 16; k = k + 1) begin
            flip_now[k] = 1'b0;
            flip_dir[k] = RELEASE;
            if (!ghost_comb[k]) begin
                if (raw_q[k] != key_state[k]) begin
                    if (deb_cnt[2*k +: 2] == 2'd2) begin
                        flip_now[k] = 1'b1;
                        flip_dir[k] = raw_q[k]; // closed -> press, open -> release
                    end
                end
            end
        end
    end

    // Temp variables for the unified pending-register update (per loop iter)
    reg [1:0] tmp_slot;
    reg       tmp_dir;

    //--------------------------------------------------------------------------
    // Synchronous design: every flip-flop lives in this single always block
    //--------------------------------------------------------------------------
    always @(posedge clk) begin
        if (!rst_n) begin
            beat_cnt  <= 4'd0;
            round_cnt <= 6'd0;
            raw_q     <= 16'd0;
            key_state <= 16'd0;
            deb_cnt   <= 32'd0;
            pend_slot <= 32'd0;
            pend_dir  <= 16'd0;
            ev_valid  <= 1'b0;
            ev_kind   <= RELEASE;
            ev_key    <= 4'd0;
        end else begin
            //------------------------------------------------------------------
            // 1) Event output / handshake.
            //    The output register is driven from the priority head
            //    (smallest key with a buffered event). A handshake pops the
            //    head in section 2 and drops valid for one cycle; the load
            //    branch then re-arbitrates the new head on the following
            //    clock. While ready is low the register (and valid) simply
            //    holds, so no event is lost and the backlog always drains
            //    smallest key number first.
            //------------------------------------------------------------------
            if (ev_valid && ready) begin
                ev_valid <= 1'b0;                 // pop head, re-arbitrate next
            end else if (!ev_valid && head_pending) begin
                ev_valid <= 1'b1;
                ev_key   <= head_key;
                ev_kind  <= pend_dir[head_key];
            end
            // (ev_valid && !ready): valid and payload hold until handshake

            //------------------------------------------------------------------
            // 2) Pending event array: apply handshake pop and round-start push
            //    together, per key, smallest key first order. Because the
            //    output register is re-arbitrated from the priority head every
            //    clock, the key handed off on a handshake equals head_key.
            //------------------------------------------------------------------
            for (k = 0; k < 16; k = k + 1) begin
                tmp_slot = pend_slot[2*k +: 2];
                tmp_dir  = pend_dir[k];

                // pop the current priority-head event on a handshake
                if (ev_valid && ready && (head_key == k[3:0])) begin
                    case (tmp_slot)
                        PEND_ONE: begin
                            tmp_slot = PEND_NONE;            // single event done
                        end
                        PEND_TWO: begin
                            tmp_slot = PEND_ONE;             // pair: 2nd remains
                            tmp_dir  = ~tmp_dir;             // opposite direction
                        end
                        default: begin
                            tmp_slot = PEND_NONE;
                        end
                    endcase
                end

                // push a freshly decided flip (round start)
                if (round_start && flip_now[k]) begin
                    case (tmp_slot)
                        PEND_NONE: begin
                            tmp_slot = PEND_ONE;
                            tmp_dir  = flip_dir[k];
                        end
                        PEND_ONE: begin
                            if (flip_dir[k] == tmp_dir) begin
                                // same direction again: net change stays one
                                tmp_slot = PEND_ONE;
                            end else begin
                                // opposite: full press/release pair buffered
                                tmp_slot = PEND_TWO;
                            end
                        end
                        PEND_TWO: begin
                            // third backlogged flip: only newest net direction
                            // is observable -> collapse to a single event
                            tmp_slot = PEND_ONE;
                            tmp_dir  = flip_dir[k];
                        end
                        default: begin
                            tmp_slot = PEND_NONE;
                        end
                    endcase
                end

                pend_slot[2*k +: 2] <= tmp_slot;
                pend_dir[k]          <= tmp_dir;
            end

            //------------------------------------------------------------------
            // 3) Round-start debounce / state update (last round's samples)
            //------------------------------------------------------------------
            if (round_start) begin
                round_cnt <= round_cnt + 6'd1;
                for (k = 0; k < 16; k = k + 1) begin
                    if (ghost_comb[k]) begin
                        // rectangle corner: keep old state, do not count
                        // (no assignment => register holds its value)
                    end else if (raw_q[k] == key_state[k]) begin
                        deb_cnt[2*k +: 2] <= 2'd0;
                    end else if (deb_cnt[2*k +: 2] == 2'd2) begin
                        key_state[k]      <= raw_q[k];       // 3rd differing round
                        deb_cnt[2*k +: 2] <= 2'd0;
                    end else begin
                        deb_cnt[2*k +: 2] <= deb_cnt[2*k +: 2] + 2'd1;
                    end
                end
            end

            //------------------------------------------------------------------
            // 4) Scan sequencing and column sampling (last beat of each row)
            //------------------------------------------------------------------
            beat_cnt <= beat_cnt + 4'd1;
            if (sample_strobe) begin
                raw_q[row_idx*4 + 0] <= ~col_sense[0];
                raw_q[row_idx*4 + 1] <= ~col_sense[1];
                raw_q[row_idx*4 + 2] <= ~col_sense[2];
                raw_q[row_idx*4 + 3] <= ~col_sense[3];
            end
        end
    end

endmodule
