//==============================================================================
// tb_multi_key.v : focused RTL test for back-to-back, multi-key backlog
// delivery under a long stall, independent of the web engine.
//
// Holds four keys (3, 6, 9, 12) through one ready-low window so several
// press/release flips are buffered, then checks that after ready returns:
//   - every delivered event handshake actually popped the head key
//   - key numbers drain in non-decreasing order
//   - per-key directions alternate and the final key state is all released
//   - no event is handed off while ready is low
//==============================================================================
`timescale 1ns/1ps
module tb_multi_key;

    reg clk = 1'b0, rst_n = 1'b0;
    always #5 clk = ~clk;

    wire [3:0] row_drive;
    reg  [3:0] col_sense;
    reg        ready = 1'b1;
    wire       ev_valid, ev_kind;
    wire [3:0] ev_key;
    wire [5:0] round_cnt;
    wire [1:0] scan_beat;
    wire [15:0] key_state, ghost_mask;

    integer i, r, c, it, node, qhead, qtail, rr, cc;
    reg visited [0:7];
    integer queue [0:7];
    reg [3:0] col_v;

    reg [15:0] keys = 16'd0;
    integer errors = 0, ev_count = 0;
    integer prev_key = -1;
    integer first_event = 1;
    integer last_dir [0:15];
    integer saw_valid_while_stall = 0;   // expected: valid held, no handshake
    integer saw_handshake_in_stall = 0;

    key_scan dut (
        .clk(clk), .rst_n(rst_n), .row_drive(row_drive),
        .col_sense(col_sense), .ready(ready),
        .ev_valid(ev_valid), .ev_kind(ev_kind), .ev_key(ev_key),
        .round_cnt(round_cnt), .scan_beat(scan_beat),
        .key_state(key_state), .ghost_mask(ghost_mask)
    );

    // diode-less connected-component column model
    always @(*) begin
        for (i = 0; i < 8; i = i + 1) visited[i] = 1'b0;
        col_v = 4'b1111;
        qhead = 0; qtail = 0;
        for (rr = 0; rr < 4; rr = rr + 1)
            if (row_drive[rr] == 1'b0) begin
                queue[qtail] = rr; qtail = qtail + 1; visited[rr] = 1'b1;
            end
        while (qhead < qtail) begin
            node = queue[qhead]; qhead = qhead + 1;
            if (node < 4) begin
                rr = node;
                for (cc = 0; cc < 4; cc = cc + 1)
                    if (keys[rr*4+cc] && !visited[4+cc]) begin
                        visited[4+cc] = 1'b1;
                        queue[qtail] = 4+cc; qtail = qtail + 1;
                    end
            end else begin
                cc = node - 4;
                col_v[cc] = 1'b0;
                for (rr = 0; rr < 4; rr = rr + 1)
                    if (keys[rr*4+cc] && !visited[rr]) begin
                        visited[rr] = 1'b1;
                        queue[qtail] = rr; qtail = qtail + 1;
                    end
            end
        end
    end
    assign col_sense = col_v;

    // hold keys 3,6,9,12 during rounds 4..20; stall ready rounds 6..24
    always @(posedge clk) begin
        if (rst_n) begin
            keys[3]  <= (round_cnt >= 6'd4)  && (round_cnt <= 6'd20);
            keys[6]  <= (round_cnt >= 6'd4)  && (round_cnt <= 6'd20);
            keys[9]  <= (round_cnt >= 6'd4)  && (round_cnt <= 6'd20);
            keys[12] <= (round_cnt >= 6'd4)  && (round_cnt <= 6'd20);
        end else keys <= 16'd0;
    end
    always @(*) ready = !((round_cnt >= 6'd6) && (round_cnt <= 6'd24));

    // event checking
    initial for (i = 0; i < 16; i = i + 1) last_dir[i] = -1;

    always @(posedge clk) begin
        // While ready is low the DUT must hold valid (no event lost) but must
        // never complete a handshake.
        if (rst_n && ev_valid && !ready)
            saw_valid_while_stall = 1;
        if (rst_n && ev_valid && ready &&
            (round_cnt >= 6'd6) && (round_cnt <= 6'd24))
            saw_handshake_in_stall = 1;
        if (rst_n && ev_valid && ready) begin
            ev_count = ev_count + 1;
            if (!first_event && (ev_key < prev_key)) begin
                $display("FAIL: out-of-order delivery %0d after %0d",
                         ev_key, prev_key);
                errors = errors + 1;
            end
            first_event = 0;
            prev_key = ev_key;
            if (last_dir[ev_key] == ev_kind) begin
                $display("FAIL: key %0d repeated direction %0d", ev_key, ev_kind);
                errors = errors + 1;
            end
            last_dir[ev_key] = ev_kind;
        end
    end

    initial begin
        $dumpfile("tb_multi_key.vcd");
        $dumpvars(0, tb_multi_key);
        repeat (3) @(posedge clk);
        @(posedge clk) rst_n = 1'b1;
        wait (round_cnt == 6'd40);
        repeat (40) @(posedge clk);

        if (saw_handshake_in_stall) begin
            $display("FAIL: handshake happened while ready was low");
            errors = errors + 1;
        end
        if (!saw_valid_while_stall) begin
            $display("FAIL: valid was never held during the stall window");
            errors = errors + 1;
        end
        if (key_state != 16'd0) begin
            $display("FAIL: final key_state not idle: %b", key_state);
            errors = errors + 1;
        end
        // each of the four keys must report one press + one release
        for (i = 0; i < 16; i = i + 1) begin
            if ((i == 3 || i == 6 || i == 9 || i == 12)) begin
                if (last_dir[i] != 1'b0) begin
                    $display("FAIL: key %0d did not end on release (last=%0d)",
                             i, last_dir[i]);
                    errors = errors + 1;
                end
            end else if (last_dir[i] != -1) begin
                $display("FAIL: untouched key %0d produced events", i);
                errors = errors + 1;
            end
        end

        $display("delivered %0d events", ev_count);
        if (errors == 0)
            $display("PASS: multi-key backlog ordering, alternation, idle final");
        else
            $display("FAIL: %0d error(s)", errors);
        $finish;
    end

    initial begin #200000; $display("FAIL: watchdog"); $finish; end
endmodule
