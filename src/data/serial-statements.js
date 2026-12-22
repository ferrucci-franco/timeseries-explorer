// One statement at a time on a DuckDB-WASM connection.
//
// A connection holds one open result. `send()` leaves the rows in the engine
// for the reader to fetch, and any other statement on the same connection
// before the last fetch throws them away: the reader then ends as if there
// were no more rows, with no error. Files opened a moment apart share the
// connection, so one file's statement could empty another's result, and a
// valid CSV was listed with 0 points.
//
// So `query()` waits for its turn, and `exclusive(run)` keeps the turn from
// the `send()` to the last row read. `run` must not call `query()` on the
// connection: it would wait for itself. `cancelSent()` takes no turn, since it
// is there to stop the statement that has it.
export function serializeStatements(conn) {
    let last = Promise.resolve();
    const exclusive = (run) => {
        const turn = last.then(run);
        last = turn.catch(() => null);
        return turn;
    };
    const query = conn.query.bind(conn);
    conn.query = (...args) => exclusive(() => query(...args));
    conn.exclusive = exclusive;
    return conn;
}
