import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { analyzeApexAst } from '../src/utils/apexAst';
import { computePerFileHashes, runBuiltInSalesforceStaticScan } from '../src/core/stages/reviewStage';
import { compressApexTestResult } from '../src/tools/sfOutputFormatter';

describe('SF-6: Built-In Apex Security & Test Quality Static Scan', () => {
  describe('Dynamic SOQL injection detection', () => {
    it('flags Database.query and Database.getQueryLocator with unescaped variable concatenation', () => {
      const apex = `
public with sharing class SearchService {
  public List<Account> find(String nameFilter) {
    return Database.query('SELECT Id, Name FROM Account WHERE Name = \\'' + nameFilter + '\\'');
  }

  public Database.QueryLocator startLocator(String status) {
    return Database.getQueryLocator('SELECT Id FROM Case WHERE Status = \\'' + status + '\\'');
  }
}
`;
      const ast = analyzeApexAst(apex);
      assert.deepEqual(ast.dynamicSoqlInjectionLines, [4, 8]);
    });

    it('does NOT flag when String.escapeSingleQuotes or Database.queryWithBinds is used', () => {
      const apex = `
public with sharing class SafeSearchService {
  public List<Account> findEscaped(String nameFilter) {
    return Database.query('SELECT Id FROM Account WHERE Name = \\'' + String.escapeSingleQuotes(nameFilter) + '\\'');
  }

  public List<Account> findWithBinds(String nameFilter) {
    Map<String, Object> binds = new Map<String, Object>{ 'name' => nameFilter };
    return Database.queryWithBinds('SELECT Id FROM Account WHERE Name = :name' + ' LIMIT 10', binds, AccessLevel.USER_MODE);
  }

  public List<Account> findLiteralConcat() {
    return Database.query('SELECT Id FROM Account ' + 'WHERE IsActive = true');
  }
}
`;
      const ast = analyzeApexAst(apex);
      assert.deepEqual(ast.dynamicSoqlInjectionLines, []);
    });

    it('does NOT flag dynamic SOQL patterns inside comments or string literals', () => {
      const apex = `
public with sharing class CommentedService {
  // Database.query('SELECT Id FROM Account WHERE Name = ' + userInput)
  /*
   * Database.getQueryLocator('SELECT Id FROM Case WHERE Subject = ' + rawInput)
   */
  public String getExample() {
    return 'Database.query(\\'SELECT Id FROM Account WHERE Name = \\' + userInput)';
  }
}
`;
      const ast = analyzeApexAst(apex);
      assert.deepEqual(ast.dynamicSoqlInjectionLines, []);
    });
  });

  describe('@AuraEnabled / @RestResource CRUD/FLS enforcement', () => {
    it('flags @AuraEnabled class executing SOQL without CRUD/FLS enforcement', () => {
      const apex = `
public with sharing class AccountController {
  @AuraEnabled(cacheable=true)
  public static List<Account> getAccounts() {
    return [SELECT Id, Name FROM Account LIMIT 50];
  }
}
`;
      const ast = analyzeApexAst(apex);
      assert.equal(ast.hasEntryPointAnnotation, true);
      assert.equal(ast.hasSoqlOrDml, true);
      assert.equal(ast.hasCrudFlsEnforcement, false);
      assert.equal(ast.missingCrudFlsOnEntryPoint, true);
    });

    it('flags @RestResource class executing DML without CRUD/FLS enforcement', () => {
      const apex = `
@RestResource(urlMapping='/v1/accounts/*')
global with sharing class AccountRestApi {
  @HttpPost
  global static Id createAccount(String name) {
    Account acc = new Account(Name = name);
    insert acc;
    return acc.Id;
  }
}
`;
      const ast = analyzeApexAst(apex);
      assert.equal(ast.missingCrudFlsOnEntryPoint, true);
    });

    it('passes when WITH USER_MODE or Security.stripInaccessible is used', () => {
      const withUserMode = `
public with sharing class SafeAccountController {
  @AuraEnabled(cacheable=true)
  public static List<Account> getAccounts() {
    return [SELECT Id, Name FROM Account WITH USER_MODE LIMIT 50];
  }
}
`;
      const withStripInaccessible = `
@RestResource(urlMapping='/v1/accounts/*')
global with sharing class SafeAccountRestApi {
  @HttpPost
  global static void createAccount(Account input) {
    SObjectAccessDecision dec = Security.stripInaccessible(AccessType.CREATABLE, new List<Account>{ input });
    insert dec.getRecords();
  }
}
`;
      assert.equal(analyzeApexAst(withUserMode).missingCrudFlsOnEntryPoint, false);
      assert.equal(analyzeApexAst(withStripInaccessible).missingCrudFlsOnEntryPoint, false);
    });
  });

  describe('Assertion-less @IsTest detection', () => {
    it('flags @IsTest class with test methods and zero assertions', () => {
      const apex = `
@IsTest
private class CoveragePaddingTest {
  @IsTest
  static void testRunOnly() {
    Account a = new Account(Name = 'Acme');
    insert a;
  }
}
`;
      const ast = analyzeApexAst(apex);
      assert.equal(ast.isTestClass, true);
      assert.equal(ast.hasTestMethods, true);
      assert.equal(ast.isAssertionLessTestClass, true);
    });

    it('passes when Assert.areEqual is present', () => {
      const apex = `
@IsTest
private class GoodAccountTest {
  @IsTest
  static void testCreate() {
    Account a = new Account(Name = 'Acme');
    insert a;
    Assert.areEqual('Acme', a.Name);
  }
}
`;
      const ast = analyzeApexAst(apex);
      assert.equal(ast.isTestClass, true);
      assert.equal(ast.hasTestMethods, true);
      assert.equal(ast.hasModernAssert, true);
      assert.equal(ast.isAssertionLessTestClass, false);
    });

    it('does NOT flag @IsTest utility/factory classes that contain no test methods', () => {
      const apex = `
@IsTest
public class TestDataFactory {
  public static Account createAccount(String name) {
    return new Account(Name = name);
  }
}
`;
      const ast = analyzeApexAst(apex);
      assert.equal(ast.isTestClass, true);
      assert.equal(ast.hasTestMethods, false);
      assert.equal(ast.isAssertionLessTestClass, false);
    });
  });

  describe('runBuiltInSalesforceStaticScan & computePerFileHashes (batched parallel I/O)', () => {
    it('surfaces all new security and test-quality findings and hashes files in parallel', async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-sec-scan-'));
      try {
        const clsDir = path.join(tmpDir, 'force-app', 'main', 'default', 'classes');
        await fs.mkdir(clsDir, { recursive: true });

        await fs.writeFile(
          path.join(clsDir, 'LeakyController.cls'),
          `public with sharing class LeakyController {
  @AuraEnabled
  public static List<Account> search(String q) {
    return Database.query('SELECT Id FROM Account WHERE Name = \\'' + q + '\\'');
  }
}
`,
          'utf-8'
        );
        await fs.writeFile(
          path.join(clsDir, 'EmptyTest.cls'),
          `@IsTest
private class EmptyTest {
  @IsTest
  static void runWithoutAsserts() {
    Integer x = 1 + 1;
  }
}
`,
          'utf-8'
        );

        const files = [
          'force-app/main/default/classes/LeakyController.cls',
          'force-app/main/default/classes/EmptyTest.cls',
        ];
        const findings = await runBuiltInSalesforceStaticScan(tmpDir, files);
        assert.ok(findings.some((f) => f.includes('SOQL injection') && f.includes('LeakyController.cls')));
        assert.ok(findings.some((f) => f.includes('CRUD/FLS') && f.includes('LeakyController.cls')));
        assert.ok(findings.some((f) => f.includes('zero Assert.*') && f.includes('EmptyTest.cls')));

        const hashes = await computePerFileHashes(tmpDir, [...files, 'force-app/main/default/classes/Missing.cls']);
        assert.equal(hashes.size, 3);
        assert.equal(hashes.get('force-app/main/default/classes/Missing.cls'), '<missing>');
        assert.equal(hashes.get(files[0])?.length, 16);
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
    });
  });

  describe('compressApexTestResult coverage prioritization', () => {
    it('prioritizes scoped class TargetService even when 30+ lower-coverage classes exist', () => {
      const coverage = Array.from({ length: 32 }, (_, idx) => ({
        name: `OtherClass${String(idx + 1).padStart(2, '0')}`,
        coveredPercent: 10 + (idx % 50),
        numLocations: 20,
        numLocationsNotCovered: 10,
      }));
      coverage.push({
        name: 'TargetService',
        coveredPercent: 95,
        numLocations: 40,
        numLocationsNotCovered: 2,
      });

      const raw = JSON.stringify({
        status: 0,
        result: {
          summary: { outcome: 'Passed', testsRan: 1, passing: 1, failing: 0 },
          tests: [{ FullName: 'TargetServiceTest.testRun', Outcome: 'Pass' }],
          coverage: { coverage },
        },
      });

      const compressed = compressApexTestResult(raw, ['TargetService']) as {
        codeCoverage?: Array<{ name: string; coveragePct: number }>;
      };

      assert.ok(Array.isArray(compressed.codeCoverage));
      assert.equal(compressed.codeCoverage!.length, 25);
      assert.equal(compressed.codeCoverage![0].name, 'TargetService');
      assert.equal(compressed.codeCoverage![0].coveragePct, 95);
    });
  });
});
