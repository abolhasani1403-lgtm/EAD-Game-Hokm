package ir.amber.hokm;

import java.io.IOException;
import java.io.Reader;
import org.mozilla.javascript.Context;
import org.mozilla.javascript.Function;
import org.mozilla.javascript.Scriptable;
import org.mozilla.javascript.ScriptableObject;

/** Runs the bundled WebView/Node bot engine without exposing Java objects or private hands. */
final class SharedBot {
    private final Scriptable scope;
    private final Scriptable engine;
    private final Scriptable json;

    SharedBot(Reader source) throws IOException {
        Context cx = enter();
        try {
            scope = cx.initSafeStandardObjects();
            cx.evaluateReader(scope, source, "hokm-engine.js", 1, null);
            engine = (Scriptable) ScriptableObject.getProperty(scope, "Hokm");
            json = (Scriptable) ScriptableObject.getProperty(scope, "JSON");
        } finally {
            Context.exit();
        }
    }

    synchronized int choose(String method, String input) {
        Context cx = enter();
        try {
            Object view = method(json, "parse").call(cx, scope, json, new Object[]{input});
            Object value = method(engine, method).call(cx, scope, engine, new Object[]{view, "pro"});
            return value instanceof Number ? ((Number) value).intValue() : -1;
        } finally {
            Context.exit();
        }
    }

    private static Function method(Scriptable object, String key) {
        return (Function) ScriptableObject.getProperty(object, key);
    }

    private static Context enter() {
        Context cx = Context.enter();
        cx.setOptimizationLevel(-1); // Android cannot load Rhino-generated JVM bytecode.
        cx.setLanguageVersion(Context.VERSION_ES6);
        return cx;
    }
}
