//==============================================================================
// tb_key_scan : self-checking testbench for key_scan
//   +scenario=A : never stops accepting (ready=1)
//   +scenario=B : ready=0 during rounds 21..40 inclusive
//
// Matrix model: diode-less 4x4. Rows are driven (1=pulled high, 0=pulled
// low), columns are weakly pulled high. A closed key shorts its row/column.
// Column voltages are found by fixed-point iteration (low if any closed key
// connects the column to a low-driven row), which naturally produces the
// column "bleed" / ghost readings of a no-diode matrix.
//==============================================================================
`timescale 1ns/1ps
module tb_key_scan;

    reg         clk = 1'b0;
    reg         rst_n = 1'b0;
    wire [3:0]  row_drive;
    wire [3:0]  col_sense;
    reg         ready;
    wire        ev_valid;
    wire        ev_kind;
    wire [3:0]  ev_key;
    wire [5:0]  round_cnt;
    wire [1:0]  scan_beat;
    wire [15:0] key_state;
    wire [15:0] ghost_mask;

    // 100 MHz clock
    always #5 clk = ~clk;

    //--------------------------------------------------------------------------
    // Test configuration
    //----------------------------------------------------------------==
    integer     scen_B = 0;          // 0 = scenario A, 1 = scenario B
    integer     max_round = 60;
    integer     stall_lo  = 21;
    integer     stall_hi  = 40;
    reg [127:0] scen_str = "A";

    // Physical key state: keys[r*4+c] == 1 means the switch is held
    reg [15:0]  keys = 16'd0;

    // Event capture
    integer ev_count = 0;
    integer ev_keys[0:63];
    integer ev_kinds[0:63];
    time    ev_times[0:63];

    integer i, j;
    reg [3:0] col_v;
    integer errors = 0;

    // Expected sequences (8 events each)
    integer exp_key[0:7];
    integer exp_kind[0:7];

    //--------------------------------------------------------------------------
    // DUT
    //--------------------------------------------------------------------------
    key_scan dut (
        .clk        (clk),
        .rst_n      (rst_n),
        .row_drive  (row_drive),
        .col_sense  (col_sense),
        .ready      (ready),
        .ev_valid   (ev_valid),
        .ev_kind    (ev_kind),
        .ev_key     (ev_key),
        .round_cnt  (round_cnt),
        .scan_beat  (scan_beat),
        .key_state  (key_state),
        .ghost_mask (ghost_mask)
    );

    //--------------------------------------------------------------------------
    // Diode-less matrix: connected-component (flood-fill) model.
    // Nodes are the 4 row lines and 4 column lines; every held switch is an
    // edge between its row node and its column node. Inactive row drivers are
    // high-Z, the scanned row is the low source. A column reads low iff the
    // switch network connects it to the active (low) row node. The flood fill
    // reproduces the multi-hop conduction paths that produce phantom / ghost
    // readings in a diode-less matrix.
    //--------------------------------------------------------------------------
    reg visited [0:7];      // nodes 0..3 = rows, 4..7 = columns
    integer queue [0:7];
    integer qhead, qtail, node, rr, cc;
    always @(*) begin
        for (i = 0; i < 8; i = i + 1) visited[i] = 1'b0;
        col_v = 4'b1111;                 // weak pull-up on every column
        qhead = 0; qtail = 0;
        // active row = the one currently driven low (one-hot low)
        for (rr = 0; rr < 4; rr = rr + 1) begin
            if (row_drive[rr] == 1'b0) begin
                queue[qtail] = rr; qtail = qtail + 1; visited[rr] = 1'b1;
            end
        end
        while (qhead < qtail) begin
            node = queue[qhead]; qhead = qhead + 1;
            if (node < 4) begin
                // row node: traverse every held switch on this row
                rr = node;
                for (cc = 0; cc < 4; cc = cc + 1) begin
                    if (keys[rr*4+cc] && !visited[4+cc]) begin
                        visited[4+cc] = 1'b1;
                        queue[qtail] = 4+cc; qtail = qtail + 1;
                    end
                end
            end else begin
                // column node reached from the low row -> column reads low
                cc = node - 4;
                col_v[cc] = 1'b0;
                for (rr = 0; rr < 4; rr = rr + 1) begin
                    if (keys[rr*4+cc] && !visited[rr]) begin
                        visited[rr] = 1'b1;
                        queue[qtail] = rr; qtail = qtail + 1;
                    end
                end
            end
        end
    end
    assign col_sense = col_v;

    //--------------------------------------------------------------------------
    // Round-driven stimulus schedule (inclusive rounds)
    //   key0 rounds 0..19 ; keys1/4 rounds 10..30 ; key2 rounds 25..30
    //--------------------------------------------------------------------------
    always @(posedge clk) begin
        if (rst_n) begin
            keys[0] <= (round_cnt <= 6'd19);
            keys[1] <= (round_cnt >= 6'd10) && (round_cnt <= 6'd30);
            keys[4] <= (round_cnt >= 6'd10) && (round_cnt <= 6'd30);
            keys[2] <= (round_cnt >= 6'd25) && (round_cnt <= 6'd30);
        end else begin
            keys <= 16'd0;
        end
    end

    // ready schedule: scenario B stalls accepting during rounds 21..40
    always @(*) begin
        if (scen_B)
            ready = !((round_cnt >= stall_lo) && (round_cnt <= stall_hi));
        else
            ready = 1'b1;
    end

    //--------------------------------------------------------------------------
    // Event monitor (handshake)
    //--------------------------------------------------------------------------
    always @(posedge clk) begin
        if (rst_n && ev_valid && ready) begin
            ev_keys[ev_count]  = ev_key;
            ev_kinds[ev_count] = ev_kind;
            ev_times[ev_count] = $time;
            ev_count = ev_count + 1;
        end
    end

    //--------------------------------------------------------------------------
    // Main
    //--------------------------------------------------------------------------
    initial begin
        if ($value$plusargs("scenario=%s", scen_str)) begin
            if (scen_str == "B") scen_B = 1;
        end
        $display("=== key_scan testbench, scenario %0s ===", scen_str);
        if (scen_B) $dumpfile("tb_key_scan_B.vcd");
        else        $dumpfile("tb_key_scan_A.vcd");
        $dumpvars(0, tb_key_scan);

        ready = 1'b1;
        repeat (3) @(posedge clk);
        @(posedge clk) rst_n = 1'b1;

        // A: P0 R0 P1 P4 P2 R1 R2 R4
        if (!scen_B) begin
            exp_key[0]=0; exp_kind[0]=1; exp_key[1]=0; exp_kind[1]=0;
            exp_key[2]=1; exp_kind[2]=1; exp_key[3]=4; exp_kind[3]=1;
            exp_key[4]=2; exp_kind[4]=1; exp_key[5]=1; exp_kind[5]=0;
            exp_key[6]=2; exp_kind[6]=0; exp_key[7]=4; exp_kind[7]=0;
        // B: P0 R0 P1 R1 P2 R2 P4 R4
        end else begin
            exp_key[0]=0; exp_kind[0]=1; exp_key[1]=0; exp_kind[1]=0;
            exp_key[2]=1; exp_kind[2]=1; exp_key[3]=1; exp_kind[3]=0;
            exp_key[4]=2; exp_kind[4]=1; exp_key[5]=2; exp_kind[5]=0;
            exp_key[6]=4; exp_kind[6]=1; exp_key[7]=4; exp_kind[7]=0;
        end

        wait (round_cnt == max_round);
        repeat (20) @(posedge clk);

        if (ev_count != 8) begin
            $display("FAIL[%0s]: event count %0d != expected 8", scen_str, ev_count);
            errors = errors + 1;
        end
        for (j = 0; j < 8; j = j + 1) begin
            if (j >= ev_count) begin
                $display("FAIL[%0s]: missing event %0d (key %0d %s)",
                         scen_str, j, exp_key[j],
                         exp_kind[j] ? "PRESS" : "RELEASE");
                errors = errors + 1;
            end else if ((ev_keys[j] != exp_key[j]) ||
                         (ev_kinds[j] != exp_kind[j])) begin
                $display("FAIL[%0s] event %0d: got key %0d %s, expected key %0d %s",
                         scen_str, j, ev_keys[j],
                         ev_kinds[j] ? "PRESS" : "RELEASE",
                         exp_key[j], exp_kind[j] ? "PRESS" : "RELEASE");
                errors = errors + 1;
            end
        end

        $display("--- observed events (scenario %0s) ---", scen_str);
        for (i = 0; i < ev_count; i = i + 1)
            $display("  #%0d t=%0t key=%0d %s", i, ev_times[i],
                     ev_keys[i], ev_kinds[i] ? "PRESS" : "RELEASE");

        if (errors == 0)
            $display("PASS[%0s]: all %0d events match the spec", scen_str, ev_count);
        else
            $display("FAIL[%0s]: %0d error(s)", scen_str, errors);
        $finish;
    end

    // Safety watchdog
    initial begin
        #200000;
        $display("FAIL: watchdog timeout");
        $finish;
    end

endmodule
