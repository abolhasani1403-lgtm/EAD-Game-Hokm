package ir.amber.hokm;

import java.nio.file.Files;
import java.nio.file.Paths;

public final class SharedBotSmoke {
    public static void main(String[] args) throws Exception {
        try (java.io.Reader source = Files.newBufferedReader(Paths.get(args[0]))) {
            SharedBot bot = new SharedBot(source);
            if (bot.choose("chooseTrump", "[0,1,2,11,12]") != 0) throw new AssertionError("trump");
            int card = bot.choose("choose", "{\"player\":1,\"hand\":[1,6,8,13,14,15,16,17,18,19,20,21,22],\"history\":[],\"trick\":[{\"p\":0,\"c\":5}],\"trump\":0,\"tricks\":[0,0],\"rounds\":[0,0],\"hakem\":0,\"target\":7}");
            if (card != 1 && card != 6 && card != 8) throw new AssertionError("must follow lead: " + card);
            System.out.println("SharedBot smoke passed");
        }
    }
}
